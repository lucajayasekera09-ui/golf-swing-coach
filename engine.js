/* Swing engine: turns a stream of pose landmarks into swings and checks the 4 positions.
   Pure JS, no DOM, so it runs the same in the browser and in node tests. */
(function (root) {
  // l = lead side, r = trail side. A right-handed golfer leads with the left side (MediaPipe's
  // left landmarks); a left-handed golfer leads with the right, so the pairs swap. Swapping them also
  // flips the target direction, because it comes from the sign of lead shoulder minus trail shoulder.
  const I_R = { nose: 0, ls: 11, rs: 12, le: 13, re: 14, lw: 15, rw: 16, lh: 23, rh: 24, la: 27, ra: 28 };
  const I_L = { nose: 0, ls: 12, rs: 11, le: 14, re: 13, lw: 16, rw: 15, lh: 24, rh: 23, la: 28, ra: 27 };

  function feat(t, lm, W, H, lefty) {
    if (!lm) return null;
    const I = lefty ? I_L : I_R;
    const p = i => ({ x: lm[i][0] * W, y: lm[i][1] * H, v: lm[i][2] == null ? 1 : lm[i][2] });
    const nose = p(I.nose), ls = p(I.ls), rs = p(I.rs), lh = p(I.lh), rh = p(I.rh);
    const lw = p(I.lw), rw = p(I.rw), le = p(I.le), la = p(I.la), ra = p(I.ra);
    if (Math.min(ls.v, rs.v, lh.v, rh.v) < 0.3) return null;
    return {
      t, lm, W, H, nose, ls, le, lw, la: la.v > 0.4 ? la : null,
      // the lower ankle is the planted foot (a heel lifts at the top and at the finish)
      footY: la.v > 0.4 && ra.v > 0.4 ? Math.max(la.y, ra.y) : la.v > 0.4 ? la.y : null,
      sh: { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 },
      hip: { x: (lh.x + rh.x) / 2, y: (lh.y + rh.y) / 2 },
      hand: { x: (lw.x + rw.x) / 2, y: (lw.y + rw.y) / 2 },
      wristGap: Math.hypot(lw.x - rw.x, lw.y - rw.y),
      sw: ls.x - rs.x,
      hipY: (lh.y + rh.y) / 2
    };
  }

  function angle(a, b, c) {
    const v1x = a.x - b.x, v1y = a.y - b.y, v2x = c.x - b.x, v2y = c.y - b.y;
    const d = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y) || 1;
    return Math.acos(Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / d))) * 180 / Math.PI;
  }

  // Coaching text for each check. pos: 1, '2a', '2b', 3
  const MSG = {
    headBack:  { pos: '1',  title: 'Head moved back',           fix: 'Keep your head still and turn around it. Don’t let it drift behind the ball.' },
    headDrop:  { pos: '1',  title: 'Head dropped',              fix: 'Stay tall on the way back. Don’t dip your head or drop the plane.' },
    sway:      { pos: '1',  title: 'Hips slid back',            fix: 'Rotate the hips, don’t slide them away from the target.' },
    shortTop:  { pos: '1',  title: 'Backswing too short',       fix: 'Turn further, until the club is parallel at the top.' },
    halfLong:  { pos: '1',  title: 'Too long for a half swing', fix: 'Stop with your hands at shoulder height.' },
    halfShort: { pos: '1',  title: 'Half swing too short',      fix: 'Take your hands back to shoulder height.' },
    noDrop:    { pos: '2a', title: 'Didn\u2019t sit down into the shift', fix: 'Shift forward and down: let your hips drop slightly as they move toward the target.' },
    noShift:   { pos: '2a', title: 'Hips didn’t shift forward', fix: 'Start down by moving your hips and front knee toward the target before you turn.' },
    lunge:     { pos: '2a', title: 'Head lunged forward',       fix: 'Let the hips shift, but keep your head still.' },
    flip:      { pos: '2b', title: 'Hands behind at impact',    fix: 'Don’t scoop. Drive the hands forward so they lead the clubhead.' },
    weightBack:{ pos: '2b', title: 'Weight back at impact',     fix: 'Get your belt buckle and weight ahead of the ball at contact.' },
    rise:      { pos: '2b', title: 'Stood up through impact',   fix: 'Don’t rise. Stay down and extend your arms.' },
    bentArm:   { pos: '2b', title: 'Lead arm bent at impact',   fix: 'Extend the lead arm through the ball.' },
    hangBack:  { pos: '3',  title: 'Hanging back',              fix: 'Keep the energy going. Finish with your weight on your front foot.' },
    noTurn:    { pos: '3',  title: 'Didn’t turn to the target', fix: 'Finish with your chest and belt buckle facing the target.' },
    shortFin:  { pos: '3',  title: 'Follow-through too short',  fix: 'Swing through to shoulder height on the target side.' },
    noFinish:  { pos: '3',  title: 'Stopped after impact',      fix: 'Keep the energy going all the way to a full finish, facing the target.' }
  };
  const POS_NAME = { '1': 'Position 1', '2a': 'Position 2A', '2b': 'Position 2B', '3': 'Position 3' };
  const SPOKEN = { '1': 'Position one', '2a': 'Position two A', '2b': 'Position two B', '3': 'Position three' };

  function analyze(frames, base, mode, strict, ts, ref) {
    ts = ts || 1;
    const k = strict || 1, S = base.S, dir = base.dir;
    // Everything is measured against the lead ankle, which stays planted, so a slightly
    // wobbly phone doesn't look like a moving head.
    const useAnk = !!base.la;
    const m = frames.map(f => {
      const ox = useAnk && f.la ? f.la.x - base.la.x : 0, oy = base.footY != null && f.footY != null ? f.footY - base.footY : 0;
      return {
        f, t: f.t,
        a: (f.hand.x - ox - base.hand.x) * dir / S,
        h: (base.sh.y - (f.hand.y - oy)) / S,
        hipDx: (f.hip.x - ox - base.hip.x) * dir / S,
        hipDy: (f.hip.y - oy - base.hip.y) / S,
        noseDx: (f.nose.x - ox - base.nose.x) * dir / S,
        noseDy: (f.nose.y - oy - base.nose.y) / S,
        hipOverLead: f.la ? (f.hip.x - f.la.x) * dir / S : null,
        swR: Math.abs(f.sw) / S
      };
    });
    let minA = 0, iThrough = -1;
    for (let i = 0; i < m.length; i++) {
      minA = Math.min(minA, m[i].a);
      if (minA < -0.5 && m[i].a > 0.3) { iThrough = i; break; }
    }
    if (iThrough < 0) return null;
    let top = 0;
    for (let i = 0; i < iThrough; i++) if (m[i].h > m[top].h) top = i;
    let imp = top + 1;
    const impEnd = m.findIndex((x, i) => i > iThrough && x.t > m[iThrough].t + 0.15 * ts);
    const lim = impEnd < 0 ? m.length : impEnd;
    for (let i = top + 1; i < lim; i++) if (m[i].h < m[imp].h) imp = i;
    if (imp >= m.length) return null;
    const mid = (m[top].h + m[imp].h) / 2;
    let p2a = top + 1;
    for (let i = top + 1; i < imp; i++) { if (m[i].h <= mid) { p2a = i; break; } }
    let maxF = imp;
    for (let i = imp; i < m.length; i++) if (m[i].a > 0 && m[i].h > m[maxF].h) maxF = i;
    let p3 = maxF;
    for (let i = maxF; i < m.length && m[i].t <= m[maxF].t + 0.25 * ts; i++) p3 = i;

    const T = m[top], A = m[p2a], B = m[imp], F = m[p3];
    // With a model swing (full swings), each check is "how far from your model swing";
    // without one (half swings), fixed limits are used.
    const R = mode === 'full' && ref ? ref : null, tol = x => x * k;
    const shift = A.hipDx - T.hipDx;
    // forward AND down: how far the hips lower from the top to the start of the downswing (positive = down)
    const near = m.slice(Math.max(top + 1, p2a - 1), p2a + 1);
    const drop = (near.length ? near.reduce((a, x) => a + x.hipDy, 0) / near.length : A.hipDy) - T.hipDy;
    const arm = angle(B.f.ls, B.f.le, B.f.lw);
    const finW = F.hipOverLead != null && base.la ? F.hipOverLead - (base.hip.x - base.la.x) * dir / S : F.hipDx;
    const fail = {};
    if (R) {
      fail.headBack = T.noseDx < R.topHead - tol(0.13);
      fail.headDrop = T.noseDy > R.topDrop + tol(0.15);
      fail.sway = T.hipDx < R.topSway - tol(0.18);
      fail.shortTop = T.h < R.topH - tol(0.25);
      fail.noShift = shift < R.shift - tol(0.2);
      if (R.drop != null) fail.noDrop = drop < R.drop - tol(0.05);
      fail.lunge = A.noseDx > R.lunge + tol(0.25);
      fail.flip = B.a < R.impHands - tol(0.2);
      fail.weightBack = B.hipDx < R.impHips - tol(0.2);
      fail.rise = -B.noseDy > R.impRise + tol(0.2);
      fail.bentArm = arm < R.arm - tol(20);
      fail.hangBack = finW < R.finHips - tol(0.3);
      fail.noFinish = F.h < R.finH - tol(0.9);
      fail.noTurn = !fail.noFinish && F.swR > R.finTurn + tol(0.35);
    } else {
      fail.headBack = T.noseDx < -0.28 * k;
      fail.headDrop = T.noseDy > 0.22 * k;
      fail.sway = T.hipDx < -0.3 * k;
      fail.shortTop = mode === 'full' && T.h < 0.55 / k;
      fail.halfLong = mode === 'half' && T.h > 0.75 * k;
      fail.halfShort = mode === 'half' && T.h < -0.35 / k;
      fail.noShift = shift < 0.12 / k;
      fail.lunge = A.noseDx > 0.4 * k;
      fail.flip = B.a < -0.1 * k;
      fail.weightBack = B.hipDx < 0.1 / k;
      fail.rise = B.noseDy < -0.22 * k;
      fail.bentArm = arm < 140 / Math.sqrt(k);
      fail.hangBack = finW < 0.3 / k;
      fail.noFinish = mode === 'full' && F.h < -0.4 / k;
      fail.noTurn = mode === 'full' && !fail.noFinish && F.swR > 0.6 * k;
      fail.shortFin = mode === 'half' && F.a < 0.7 / k;
    }
    const errs = Object.keys(MSG).filter(id => fail[id]);
    const checked = Object.keys(MSG).filter(id => typeof fail[id] === 'boolean' && (mode === 'full' ? !/^half|shortFin/.test(id) : !/^shortTop|noTurn|noFinish|noDrop/.test(id)));

    // Too few frames through the downswing means impact may have been missed: don't guess at 2A/2B.
    const span = (m[m.length - 1].t - m[0].t) / ts, fps = span > 0 ? (m.length - 1) / span : 0;
    const sparse = fps < 12 || imp - top < 4;
    // When tracking is slow the exact top, impact and finish frames can be missed, so only the
    // checks that don't depend on catching an exact frame are kept.
    const SPARSE_OK = { headBack: 1, headDrop: 1, sway: 1, hangBack: 1, halfLong: 1 };
    const kept = sparse ? errs.filter(id => SPARSE_OK[id]) : errs;
    const maybe = sparse ? errs.filter(id => !SPARSE_OK[id]) : [];
    const r = n => Math.round(n * 100) / 100;
    return {
      mode, errs: kept, maybe, sparse, fps: Math.round(fps),
      idx: { top, p2a, imp, p3 },
      poses: [top, p2a, imp, p3].map(i => m[i].f.lm.map(q => [Math.round(((q[0] * base.W - base.hip.x) * dir / S) * 1000) / 1000, Math.round(((q[1] * base.H - base.hip.y) / S) * 1000) / 1000])),
      times: { '1': T.t, '2a': A.t, '2b': B.t, '3': F.t },
      checked,
      metrics: { drop: r(drop), topHead: r(T.noseDx), topDrop: r(T.noseDy), topSway: r(T.hipDx), topH: r(T.h), shift: r(shift), lunge: r(A.noseDx), impHands: r(B.a), impHips: r(B.hipDx), impRise: r(-B.noseDy), arm: Math.round(arm), finHips: r(finW), finTurn: r(F.swR), finA: r(F.a), finH: r(F.h) }
    };
  }

  function createEngine(opt) {
    opt = opt || {};
    let mode = opt.mode || 'full', strict = opt.strict || 1, ref = opt.ref || null, lefty = !!opt.lefty;
    const ts = opt.timeScale || 1, minStill = opt.minStill || 0.35;
    let lastF = null;
    const stats = { pose: 0, frames: 0, still: 0, faceOn: 0, address: 0, sideOn: 0, starts: 0, aborts: 0, swings: 0 };
    let state = 'search', win = [], base = null, buf = [], swingStart = 0, minA = 0, maxH = -9, tThrough = 0, stillSince = 0, cool = 0, lastSeen = 0, finH = -9;

    function setBase() {
      const n = win.length, avg = g => win.reduce((s, f) => s + g(f), 0) / n;
      base = {
        S: Math.abs(avg(f => f.sw)), dir: Math.sign(avg(f => f.sw)) || 1,
        nose: { x: avg(f => f.nose.x), y: avg(f => f.nose.y) },
        hip: { x: avg(f => f.hip.x), y: avg(f => f.hip.y) },
        sh: { x: avg(f => f.sh.x), y: avg(f => f.sh.y) },
        hand: { x: avg(f => f.hand.x), y: avg(f => f.hand.y) },
        la: win.every(f => f.la) ? { x: avg(f => f.la.x), y: avg(f => f.la.y) } : null,
        footY: win.every(f => f.footY != null) ? avg(f => f.footY) : null,
        lm: win[win.length - 1].lm, W: win[win.length - 1].W, H: win[win.length - 1].H
      };
    }
    function isAddress(f) {
      const S = Math.abs(f.sw);
      return S > 20 && f.hand.y - f.sh.y > 1.0 * S && f.wristGap < 0.7 * S;
    }

    function push(t, lm, W, H) {
      const f = feat(t, lm, W, H, lefty);
      stats.frames++;
      if (f) {
        stats.pose++;
        const torso = Math.hypot(f.sh.x - f.hip.x, f.sh.y - f.hip.y) || 1;
        const pf = lastF; lastF = f;
        const calm = pf && Math.hypot(f.hand.x - pf.hand.x, f.hand.y - pf.hand.y) < 0.04 * torso;
        if (calm && f.hand.y > f.sh.y + 0.5 * torso && Math.abs(f.hand.x - f.hip.x) < 0.35 * torso) { stats.still++; if (Math.abs(f.sw) / torso < 0.38) stats.sideOn++; else if (Math.abs(f.sw) / torso > 0.6) stats.faceOn++; }
      }
      if (!f) {
        if (state !== 'search' && t - lastSeen > 1.0 * ts) { state = 'search'; win = []; buf = []; return { type: 'lost' }; }
        return null;
      }
      lastSeen = t;
      if (state === 'cool') { if (t < cool) return null; state = base ? 'ready' : 'search'; win = []; }

      if (state === 'search' || state === 'ready') {
        if (isAddress(f)) {
          win.push(f);
          while (win.length && win[0].t < t - Math.max(0.5, minStill + 0.15) * ts) win.shift();
          const S = Math.abs(f.sw);
          const xs = win.map(w => w.hand.x), ys = win.map(w => w.hand.y);
          const still = Math.max(...xs) - Math.min(...xs) < 0.18 * S && Math.max(...ys) - Math.min(...ys) < 0.18 * S;
          if (still && win[win.length - 1].t - win[0].t > minStill * ts) {
            setBase();
            if (state === 'search') { state = 'ready'; stats.address++; return { type: 'address' }; }
          }
          return null;
        }
        if (state === 'ready') {
          const a = (f.hand.x - base.hand.x) * base.dir / base.S;
          if (a < -0.45) {
            state = 'swing'; swingStart = t; minA = a; maxH = -9; tThrough = 0; stillSince = 0; finH = -9;
            buf = win.slice(-6).concat([f]); win = []; stats.starts++;
            return { type: 'start' };
          }
          return null;
        }
        win = [];
        return null;
      }

      if (state === 'swing') {
        buf.push(f);
        const a = (f.hand.x - base.hand.x) * base.dir / base.S;
        const h = (base.sh.y - f.hand.y) / base.S;
        minA = Math.min(minA, a); maxH = Math.max(maxH, h);
        if (!tThrough && minA < -0.5 && a > 0.3) tThrough = t;
        if (!tThrough && (t - swingStart > 4 * ts || (t - swingStart > 1.1 * ts && maxH < -0.9))) { state = 'ready'; buf = []; win = []; stats.aborts++; return { type: 'abort' }; }
        if (tThrough) {
          const prev = buf[buf.length - 2];
          const sp = prev ? Math.hypot(f.hand.x - prev.hand.x, f.hand.y - prev.hand.y) / base.S / Math.max(1e-3, t - prev.t) * ts : 9;
          if (sp < 0.8) { if (!stillSince) stillSince = t; } else stillSince = 0;
          if (a > 0) finH = Math.max(finH, h);
          const fallingBack = finH > -9 && h < finH - 0.45 && t - tThrough > 0.25 * ts;
          if (t - tThrough > 1.6 * ts || fallingBack || (stillSince && t - stillSince > 0.3 * ts && t - tThrough > 0.5 * ts)) {
            const res = analyze(buf, base, mode, strict, ts, ref);
            const frames = buf; buf = []; state = 'cool'; cool = t + 0.1 * ts;
            if (res) stats.swings++; else stats.aborts++;
            return res ? { type: 'swing', result: res, frames, base, timeScale: ts } : { type: 'abort' };
          }
        }
      }
      return null;
    }
    return {
      push,
      reset() { state = 'search'; win = []; buf = []; base = null; },
      setMode(x) { mode = x; }, setStrict(x) { strict = x; }, setRef(x) { ref = x || null; },
      setLefty(x) { lefty = !!x; state = 'search'; win = []; buf = []; base = null; },
      get lefty() { return lefty; },
      get state() { return state; },
      get stats() { return stats; },
      timeScale: ts,
      get base() { return base; },
      feat
    };
  }

  function speech(res) {
    const tail = res.sparse ? ' The camera was too slow to check impact.' : '';
    if (!res.errs.length) return (res.sparse ? 'Top and finish look good.' : 'Good swing.') + tail;
    const e = res.errs.slice(0, 2).map(id => SPOKEN[MSG[id].pos] + '. ' + MSG[id].title + '. ' + MSG[id].fix);
    return e.join(' ') + tail;
  }

  // Which body part to light up for each fault
  // What a position looks like when it's right, for the "what you did right" list
  const GOOD = { headBack: 'Head stayed still', headDrop: 'Stayed tall at the top', sway: 'Hips turned, no slide', shortTop: 'Full turn, club to parallel', halfLong: 'Hands stopped at shoulder height', halfShort: 'Hands back to shoulder height',
    noDrop: 'Sat down into the shift', noShift: 'Hips shifted forward first', lunge: 'Head stayed back', flip: 'Hands ahead at impact', weightBack: 'Weight forward at impact', rise: 'Stayed down through impact', bentArm: 'Lead arm extended',
    hangBack: 'Weight onto the front foot', noTurn: 'Turned to face the target', noFinish: 'Full follow-through', shortFin: 'Followed through to shoulder height' };
  const PART = { noDrop: 'hips', headBack: 'head', headDrop: 'head', lunge: 'head', rise: 'head', sway: 'hips', noShift: 'hips', weightBack: 'hips', hangBack: 'hips', flip: 'hands', bentArm: 'leadArm', shortTop: 'arms', halfLong: 'arms', halfShort: 'arms', shortFin: 'arms', noFinish: 'arms', noTurn: 'shoulders' };
  const api = { createEngine, analyze, MSG, POS_NAME, PART, GOOD, speech, feat };
  if (typeof module !== 'undefined') module.exports = api; else root.GolfEngine = api;
})(this);
