/* Math Arcade engine: facts, mastery tracking, round building, strategy hints, spoken-number parsing.
   No DOM code here so it can be tested in Node. */
(function (root) {
  'use strict';

  const OPS = {
    add: { sym: '+', name: 'Addition', word: 'plus' },
    sub: { sym: '−', name: 'Subtraction', word: 'minus' },
    mul: { sym: '×', name: 'Multiplication', word: 'times' },
    div: { sym: '÷', name: 'Division', word: 'divided by' }
  };
  const OP_KEYS = ['add', 'sub', 'mul', 'div'];

  const FAST_MS_TAP = 3000;   // answered right within 3 s = automatic
  const FAST_MS_VOICE = 5000; // extra time for speaking and recognition lag
  const MASTERED = 4;
  const MAX_LVL = 5;
  const DAY = 86400000;
  const REVIEW_AFTER = { 4: 1 * DAY, 5: 4 * DAY };

  // a and b are always the two "small" numbers 1..9.
  // add: a + b      sub: (a+b) − a = b
  // mul: a × b      div: (a×b) ÷ a = b
  function makeFact(op, a, b) {
    let left, right, answer;
    if (op === 'add') { left = a; right = b; answer = a + b; }
    else if (op === 'sub') { left = a + b; right = a; answer = b; }
    else if (op === 'mul') { left = a; right = b; answer = a * b; }
    else { left = a * b; right = a; answer = b; }
    return { key: op + ':' + a + ':' + b, op, a, b, left, right, answer, diff: difficulty(op, a, b) };
  }

  function factFromKey(key) {
    const [op, a, b] = key.split(':');
    return makeFact(op, +a, +b);
  }

  // Level 1: numbers 1-9 (81 facts per operation). Level 2: through 12 (144 facts per operation).
  function allFacts(op, max) {
    max = max || 9;
    const out = [];
    for (let a = 1; a <= max; a++) for (let b = 1; b <= max; b++) out.push(makeFact(op, a, b));
    return out;
  }
  function maxFor(state, op) { return state && state.level && state.level[op] === 2 ? 12 : 9; }
  function levelFacts(state, op) { return allFacts(op, maxFor(state, op)); }

  // Level 2 unlocks for an operation once every 1-9 fact in it is mastered. Unlocking is permanent.
  // Returns the list of operations that just unlocked.
  function checkLevelUps(state) {
    state.level = state.level || {};
    const up = [];
    OP_KEYS.forEach(op => {
      if (state.level[op] === 2) return;
      if (allFacts(op, 9).every(f => status(state, f.key) === 'green')) { state.level[op] = 2; up.push(op); }
    });
    return up;
  }

  // Lower = taught earlier. Follows the strategy order: easy anchors first, hard facts last.
  function difficulty(op, a, b) {
    const lo = Math.min(a, b), hi = Math.max(a, b);
    let d;
    if (hi >= 10) {
      // Level 2 facts: 10s are easy, 11s next, 12s last
      if (op === 'add' || op === 'sub') d = hi === 10 ? 1.2 : (lo >= 10 ? 3 : hi === 11 ? 2 : 2.6);
      else d = (a === 10 || b === 10) ? 1.2 : (hi === 11 && lo <= 9) ? 1.8 : lo === 1 ? 1 : lo === 2 ? 1.6 : lo === 5 ? 2.2 : (hi === 11 ? 3.5 : 4.2) + (a * b) / 1000;
      if (op === 'sub' || op === 'div') d += 0.25;
      return d;
    }
    if (op === 'add' || op === 'sub') {
      if (lo <= 2) d = 1;
      else if (a === b) d = 2;
      else if (a + b === 10) d = 2.5;
      else if (hi - lo === 1) d = 3;
      else if (hi === 9) d = 3.5;
      else if (hi === 8) d = 4;
      else d = 5;
      d += (a + b) / 100;
    } else {
      if (lo === 1) d = 1;
      else if (lo === 2) d = 1.5;
      else if (lo === 5) d = 2;
      else if (hi === 9 || lo === 9) d = 3;
      else if (a === b) d = (a >= 6 ? 4.5 : 3);
      else if (lo === 3) d = 3.5;
      else if (lo === 4) d = 4;
      else d = 5 + (a * b) / 100; // 6x7, 6x8, 7x8 and friends
      d += (a * b) / 1000;
    }
    if (op === 'sub' || op === 'div') d += 0.25;
    return d;
  }

  // ---------- state ----------
  function newState() {
    return {
      v: 1, kid: '', pin: '', family: '', created: Date.now(),
      facts: {}, sessions: [], best: {}, placed: {}, updated: Date.now()
    };
  }

  function factState(state, key) {
    return state.facts[key] || { lvl: 0, seen: 0, right: 0, wrong: 0, last: 0, lastWrong: 0, ms: [] };
  }

  function status(state, key) {
    const s = state.facts[key];
    if (!s || !s.seen) return 'new';
    if (s.lvl >= MASTERED) return 'green';
    if (s.lvl >= 2 || !s.wrong) return 'yellow';
    return 'red'; // has missed it and is still near the bottom
  }

  // Record one answer. Returns {fast, masteredNow}.
  function record(state, fact, correct, ms, fastLimit, now) {
    now = now || Date.now();
    const s = factState(state, fact.key);
    const before = s.lvl;
    s.seen++;
    s.last = now;
    let fast = false;
    if (correct) {
      s.right++;
      s.ms.push(Math.round(ms));
      if (s.ms.length > 5) s.ms.shift();
      fast = ms <= fastLimit;
      if (fast && s.seen === 1) s.lvl = Math.max(s.lvl, 2); // first time ever and already automatic
      else if (fast) s.lvl = Math.min(MAX_LVL, s.lvl + 1);
      else if (s.lvl < 2) s.lvl += 1;      // right but slow: still learning
      else if (s.lvl > 3) s.lvl = 3;       // was "mastered" but now slow: not automatic yet
    } else {
      s.wrong++;
      s.lastWrong = now;
      s.lvl = Math.max(0, s.lvl - 2);
    }
    state.facts[fact.key] = s;
    state.updated = now;
    return { fast, masteredNow: before < MASTERED && s.lvl >= MASTERED };
  }

  // A "skip / I don't know" is not a wrong answer in the placement check, but in practice it is.
  function recordSkip(state, fact, now) {
    return record(state, fact, false, 0, 0, now);
  }

  function isDue(s, now) {
    if (s.lvl < MASTERED) return true;
    return now - s.last >= (REVIEW_AFTER[s.lvl] || DAY);
  }

  // ---------- rounds ----------
  // Incremental rehearsal: a few facts he is learning, each repeated 3 times,
  // spread out between facts he already knows (or the next easiest ones).
  function buildRound(state, ops, opts) {
    opts = opts || {};
    const n = opts.length || 20;
    const now = opts.now || Date.now();
    const rand = opts.rand || Math.random;
    const facts = [];
    ops.forEach(op => levelFacts(state, op).forEach(f => facts.push(f)));

    const learning = facts.filter(f => { const s = state.facts[f.key]; return s && s.seen && s.lvl < MASTERED; })
      .sort((x, y) => {
        const sx = state.facts[x.key], sy = state.facts[y.key];
        // easier facts first so he builds from anchors he can lean on, then lowest level
        return (Math.floor(x.diff) - Math.floor(y.diff)) || (sx.lvl - sy.lvl) || (x.diff - y.diff);
      });
    const unseen = facts.filter(f => !(state.facts[f.key] && state.facts[f.key].seen))
      .sort((x, y) => x.diff - y.diff);
    const known = facts.filter(f => { const s = state.facts[f.key]; return s && s.lvl >= MASTERED; });

    // Shuffle within each difficulty tier so new facts don't arrive in a predictable order.
    const tiered = list => {
      const groups = {};
      list.forEach(f => { const t = Math.floor(f.diff); (groups[t] = groups[t] || []).push(f); });
      return Object.keys(groups).sort((x, y) => x - y).flatMap(t => shuffle(groups[t], rand));
    };
    const unseenMixed = tiered(unseen);

    // Focus: facts in his current game level come first, so levels move in clear steps.
    const focusSet = new Set(opts.focus || []);
    const inFocus = f => focusSet.has(f.key);
    const focusLearning = learning.filter(inFocus), focusUnseen = unseenMixed.filter(inFocus);

    // Working set: up to 4 facts being learned, each with a different answer.
    const working = [];
    const takeWorking = (f) => { if (working.length < 4 && !working.some(w => w.answer === f.answer || w.key === f.key)) working.push(f); };
    if (focusSet.size) {
      // current level first: facts he's learning in it, then ones he hasn't seen yet
      focusLearning.forEach(takeWorking);
      focusUnseen.forEach(takeWorking);
    }
    learning.forEach(takeWorking);
    const newRoom = working.length >= 3 ? 0 : working.length >= 1 ? 2 : 4;
    let added = 0;
    for (const f of unseenMixed) { if (added >= newRoom || working.length >= 4) break; const n = working.length; takeWorking(f); if (working.length > n) added++; }

    // Fillers: due known facts (oldest first), then other known, then next new facts, then more learning.
    const dueKnown = known.filter(f => isDue(state.facts[f.key], now))
      .sort((x, y) => state.facts[x.key].last - state.facts[y.key].last);
    const otherKnown = shuffle(known.filter(f => !dueKnown.includes(f)), rand);
    const usedKeys = new Set(working.map(f => f.key));
    const fillers = [];
    const fillerOrder = focusSet.size
      ? [dueKnown.slice(0, 3), shuffle(focusLearning.concat(focusUnseen), rand), dueKnown.slice(3), otherKnown, shuffle(learning, rand), unseenMixed]
      : [dueKnown, otherKnown, unseenMixed, shuffle(learning, rand)];
    fillerOrder.forEach(list => list.forEach(f => {
      if (!usedKeys.has(f.key)) { usedKeys.add(f.key); fillers.push(f); }
    }));

    // Build the round. Rules: never the same fact or the same answer twice in a row,
    // and no answer more than about 15% of the round, so he can't guess by pattern.
    const cap = Math.max(2, Math.ceil(n * 0.15));
    const count = {};
    const seq = [];
    const fits = (f, prev, strict) => (!prev || (f.key !== prev.key && f.answer !== prev.answer)) && (!strict || (count[f.answer] || 0) < cap);
    const sched = working.map((f, j) => ({ f, next: j * 2, left: 3 }));
    working.forEach(f => { count[f.answer] = (count[f.answer] || 0) + 3; }); // reserve their repeats up front
    const pool = fillers.slice();
    const backup = shuffle(facts, rand);
    for (let i = 0; i < n; i++) {
      const prev = seq[seq.length - 1];
      let pick = null;
      const due = sched.find(w => w.left > 0 && w.next <= i && fits(w.f, prev, false));
      let fromWorking = false;
      if (due) { pick = due.f; due.left--; due.next = i + 3; fromWorking = true; }
      if (!pick) for (const strict of [true, false]) {
        const k = pool.findIndex(f => fits(f, prev, strict));
        if (k >= 0) { pick = pool.splice(k, 1)[0]; break; }
      }
      if (!pick) { const w = sched.find(w => w.left > 0 && fits(w.f, prev, false)); if (w) { pick = w.f; w.left--; fromWorking = true; } }
      if (!pick) pick = backup.find(f => fits(f, prev, true)) || backup.find(f => fits(f, prev, false)) || backup[0];
      seq.push(pick);
      if (!fromWorking) count[pick.answer] = (count[pick.answer] || 0) + 1;
    }
    return seq;
  }

  // Placement check: a spread of facts from easy to hard so we skip what he already knows.
  function buildPlacement(op, count, rand) {
    rand = rand || Math.random;
    const sorted = allFacts(op).sort((x, y) => x.diff - y.diff);
    count = count || 27;
    const step = sorted.length / count;
    const picked = [];
    for (let i = 0; i < count; i++) picked.push(sorted[Math.floor(i * step + rand() * step)]);
    // Keep it roughly easy -> hard (thirds), but mix the order inside each third
    // and never put the same answer back to back.
    const third = Math.ceil(count / 3), out = [];
    for (let t = 0; t < count; t += third) {
      const chunk = shuffle(picked.slice(t, t + third), rand);
      while (chunk.length) {
        const prev = out[out.length - 1];
        let k = chunk.findIndex(f => !prev || f.answer !== prev.answer);
        if (k < 0) k = 0;
        out.push(chunk.splice(k, 1)[0]);
      }
    }
    // Repair any leftover same-answer neighbors by swapping with a nearby problem that fits.
    const okAt = (arr, i, f) => (i === 0 || arr[i - 1].answer !== f.answer) && (i === arr.length - 1 || arr[i + 1].answer !== f.answer);
    for (let i = 1; i < out.length; i++) {
      if (out[i].answer !== out[i - 1].answer) continue;
      for (let d = 1; d < out.length; d++) {
        const j = (i + d) % out.length;
        if (j === i || j === i - 1) continue;
        const a = out[i], b = out[j];
        out[i] = b; out[j] = a;
        if (okAt(out, i, b) && okAt(out, j, a)) break;
        out[i] = a; out[j] = b;
      }
    }
    return out;
  }

  // During placement: a fast right answer means "he knows this one".
  // The turnaround fact (3x7 -> 7x3) gets a smaller boost.
  function recordPlacement(state, fact, correct, ms, fastLimit, now) {
    now = now || Date.now();
    const s = factState(state, fact.key);
    s.seen++; s.last = now;
    if (correct) {
      s.right++; s.ms.push(Math.round(ms));
      s.lvl = Math.max(s.lvl, ms <= fastLimit ? 3 : 1);
    } else {
      s.wrong++; s.lastWrong = now; s.lvl = 0;
    }
    state.facts[fact.key] = s;
    if (correct && ms <= fastLimit && (fact.op === 'add' || fact.op === 'mul') && fact.a !== fact.b) {
      const tk = fact.op + ':' + fact.b + ':' + fact.a;
      const t = factState(state, tk);
      if (!t.seen) { t.seen = 1; t.last = now; t.lvl = Math.max(t.lvl, 2); state.facts[tk] = t; }
    }
    state.updated = now;
  }

  function shuffle(arr, rand) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }

  // ---------- strategy hints ----------
  function addHint(a, b) {
    const hi = Math.max(a, b), lo = Math.min(a, b), sum = a + b;
    if (hi === 10 && lo < 10) return `Adding 10 is easy: 10 + ${lo} is ${sum}.`;
    if (lo >= 10) return `Add the tens, then the ones: 10 + 10 is 20, and ${lo - 10} + ${hi - 10} is ${lo + hi - 20}, so ${sum}.`;
    if (hi >= 11) return `Split ${hi} into 10 and ${hi - 10}. 10 + ${lo} is ${10 + lo}, plus ${hi - 10} more is ${sum}.`;
    if (lo === 1) return `Just count up one: ${hi}, ${sum}.`;
    if (lo === 2) return `Count up two from ${hi}: ${hi + 1}, ${sum}.`;
    if (a === b) return `Doubles: ${a} + ${a} is ${sum}.`;
    if (sum === 10) return `${a} and ${b} are a ten pair. They make 10.`;
    if (hi - lo === 1) return `Near double: ${lo} + ${lo} is ${lo * 2}, plus 1 more is ${sum}.`;
    if (sum > 10) {
      const need = 10 - hi, rest = lo - need;
      return `Make 10: ${hi} needs ${need} to make 10. Take ${need} from the ${lo}, leaving ${rest}. 10 + ${rest} = ${sum}.`;
    }
    if (hi - lo === 2) return `Double the middle: ${lo + 1} + ${lo + 1} is ${sum}.`;
    return `Start at ${hi} and count up ${lo}: that lands on ${sum}.`;
  }

  function mulHint(a, b) {
    const lo = Math.min(a, b), hi = Math.max(a, b), p = a * b;
    if (lo === 1) return `Times 1 keeps the number the same: ${hi}.`;
    if (a === 10 || b === 10) { const o = a === 10 ? b : a; return `Times 10 puts a zero on the end: ${o} × 10 is ${p}.`; }
    if (lo === 2) return `Times 2 is a double: ${hi} + ${hi} is ${p}.`;
    if (hi === 11 && lo <= 9) return `11 times a single number repeats it: ${lo} × 11 is ${p}.`;
    if (hi >= 11) {
      // split the 11 or 12 into 10 + the rest
      const r = hi - 10;
      return `Split ${hi} into 10 + ${r}. ${lo} × 10 is ${lo * 10}, ${lo} × ${r} is ${lo * r}. ${lo * 10} + ${lo * r} is ${p}.`;
    }
    if (lo === 5 || hi === 5) { const o = lo === 5 ? hi : lo; return `Times 5 is half of times 10: ${o} × 10 is ${o * 10}, half of that is ${p}.`; }
    if (hi === 9) return `Times 9 is times 10 minus one group: ${lo} × 10 is ${lo * 10}, minus ${lo} is ${p}.`;
    if (a === b) {
      const known = { 3: '', 4: '', 6: '6 × 5 is 30, plus one more 6 is 36.', 7: '7 × 5 is 35, plus two more 7s (14) is 49.', 8: '8 × 4 is 32, double it: 64.' };
      return known[a] ? `Square fact. ${known[a]}` : `Square fact: ${a} groups of ${a} is ${p}.`;
    }
    if (lo === 3) return `Times 3 is double plus one more group: ${hi} + ${hi} is ${hi * 2}, plus ${hi} is ${p}.`;
    if (lo === 4) return `Times 4 is double, then double again: ${hi} → ${hi * 2} → ${p}.`;
    if (lo === 6) return `Times 6 is times 5 plus one more group: ${hi} × 5 is ${hi * 5}, plus ${hi} is ${p}.`;
    if (lo === 7 && hi === 8) return `Count 5, 6, 7, 8: 56 = 7 × 8. Or 7 × 7 is 49, plus one more 7 is 56.`;
    if (lo === 8 || hi === 8) { const o = hi === 8 ? lo : hi; return `Times 8 is double, double, double: ${o} → ${o * 2} → ${o * 4} → ${p}.`; }
    return `${lo} × 5 is ${lo * 5}, plus ${hi - 5} more groups of ${lo} is ${p}.`;
  }

  function subHint(a, b) {
    // c − a = b. Always flip it to addition: a + what = c? Then check with a + b = c.
    const c = a + b;
    const ask = `Flip it to addition: ${a} + what = ${c}? `;
    const end = ` So ${a} + ${b} = ${c}, which means ${c} − ${a} = ${b}.`;
    let how;
    if (a === 1) how = `One less than ${c} is ${b}.`;
    else if (a === 2) how = `Count back 2 from ${c}: ${c - 1}, ${b}.`;
    else if (b <= 2) how = `${a} and ${c} are close. Count up from ${a} to ${c}: that's ${b}.`;
    else if (a === b) how = `It's a double. Half of ${c} is ${b}.`;
    else if (c === 10) how = `Ten pair: ${a} and ${b} make 10.`;
    else if (a >= 10) how = `Take away the 10 first: ${c} − 10 is ${c - 10}. Then take away ${a - 10} more: ${c - 10} − ${a - 10} is ${b}.`;
    else if (b === 10) how = `Adding 10 is easy: ${a} + 10 is ${c}.`;
    else if (c > 10) { const toTen = 10 - a; how = `Count up to 10 first: ${a} + ${toTen} = 10. Then ${c - 10} more gets to ${c}. ${toTen} + ${c - 10} = ${b}.`; }
    else how = `Count up from ${a} to ${c}: that's ${b}.`;
    return ask + how + end;
  }

  function divHint(a, b) {
    // c ÷ a = b. Always flip it to multiplication: a × what = c? Then check with a × b = c.
    const c = a * b;
    const ask = `Flip it to multiplication: ${a} × what = ${c}? `;
    const end = ` So ${a} × ${b} = ${c}, which means ${c} ÷ ${a} = ${b}.`;
    if (a === 1) return ask + `1 times any number is that number.` + end;
    if (b === 1) return ask + `Any number times 1 stays the same.` + end;
    if (b <= 5 || ((a === 2 || a === 5) && b <= 9)) {
      const jumps = []; for (let i = 1; i <= b; i++) jumps.push(a * i);
      return ask + `Count by ${a}s up to ${c}: ${jumps.join(', ')}. That's ${b} jumps.` + end;
    }
    return ask + mulHint(a, b) + end;
  }

  // Every hint finishes by checking the answer with the opposite operation.
  function hint(fact) {
    const { op, a, b } = fact;
    if (op === 'add') return addHint(a, b) + ` Check it with subtraction: ${a + b} − ${b} = ${a}.`;
    if (op === 'mul') return mulHint(a, b) + ` Check it with division: ${a * b} ÷ ${b} = ${a}.`;
    if (op === 'sub') return subHint(a, b);
    return divHint(a, b);
  }

  // ---------- speech ----------
  function sayFact(fact) {
    return `${fact.left} ${OPS[fact.op].word} ${fact.right}`;
  }

  const WORDS = {
    zero: 0, oh: 0, one: 1, won: 1, two: 2, to: 2, too: 2, three: 3, tree: 3, free: 3, four: 4, for: 4, fore: 4,
    five: 5, six: 6, sicks: 6, seven: 7, eight: 8, ate: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
    thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19
  };
  const TENS = { twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

  // Returns a number or null. Takes the LAST number said, so "um, 56" or "is it 54... 56" uses the final answer.
  function parseSpoken(text) {
    if (!text) return null;
    const t = String(text).toLowerCase().replace(/-/g, ' ').replace(/[^a-z0-9 ]/g, ' ');
    const digits = t.match(/\d+/g);
    if (digits) return parseInt(digits[digits.length - 1], 10);
    const toks = t.split(/\s+/).filter(Boolean);
    let last = null;
    for (let i = 0; i < toks.length; i++) {
      const w = toks[i];
      if (TENS[w] !== undefined) {
        let v = TENS[w];
        const nx = toks[i + 1];
        if (nx && WORDS[nx] !== undefined && WORDS[nx] > 0 && WORDS[nx] < 10) { v += WORDS[nx]; i++; }
        last = v;
      } else if (WORDS[w] !== undefined) {
        // "to" / "for" / "oh" only count when they are the whole answer, they are common filler words
        if ((w === 'to' || w === 'too' || w === 'for' || w === 'oh' || w === 'won' || w === 'ate') && toks.length > 1) continue;
        last = WORDS[w];
      }
    }
    return last;
  }

  // ---------- stats for the parent dashboard ----------
  function dayKey(ts) {
    const d = new Date(ts);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function summary(state, now) {
    now = now || Date.now();
    const ops = {};
    OP_KEYS.forEach(op => {
      let g = 0, y = 0, r = 0;
      const fs = levelFacts(state, op);
      fs.forEach(f => { const st = status(state, f.key); if (st === 'green') g++; else if (st === 'yellow') y++; else if (st === 'red') r++; });
      ops[op] = { mastered: g, learning: y, struggling: r, total: fs.length, pct: Math.round(g / fs.length * 100), level: maxFor(state, op) === 12 ? 2 : 1 };
    });

    const byDay = {};
    state.sessions.forEach(s => { const k = dayKey(s.at); byDay[k] = (byDay[k] || 0) + s.ms; });
    // walk calendar days (not 24-hour blocks) so daylight saving changes can't skip or repeat a day
    const daysAgo = n => { const d = new Date(now); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - n); return d.getTime(); };
    const days = [];
    for (let i = 13; i >= 0; i--) { const k = dayKey(daysAgo(i)); days.push({ day: k, minutes: Math.round((byDay[k] || 0) / 60000 * 10) / 10 }); }

    let streak = 0;
    let back = byDay[dayKey(now)] ? 0 : 1; // streak still alive if he practiced yesterday
    while (byDay[dayKey(daysAgo(back))]) { streak++; back++; }

    function window(fromDaysAgo, toDaysAgo) {
      const lo = now - fromDaysAgo * DAY, hi = now - toDaysAgo * DAY;
      let asked = 0, correct = 0, ms = 0;
      state.sessions.forEach(s => { if (s.at > lo && s.at <= hi) { asked += s.asked; correct += s.correct; ms += s.sumMs; } });
      return { asked, accuracy: asked ? Math.round(correct / asked * 100) : null, avgSec: correct ? Math.round(ms / correct / 100) / 10 : null };
    }

    const stuck = Object.keys(state.facts)
      .map(k => ({ key: k, s: state.facts[k] }))
      .filter(x => x.s.wrong >= 2 && x.s.lvl < MASTERED)
      .sort((x, y) => (y.s.wrong - x.s.wrong) || (y.s.lastWrong - x.s.lastWrong))
      .slice(0, 8)
      .map(x => { const f = factFromKey(x.key); return { key: x.key, text: `${f.left} ${OPS[f.op].sym} ${f.right} = ${f.answer}`, wrong: x.s.wrong }; });

    return { ops, days, streak, thisWeek: window(7, 0), lastWeek: window(14, 7), stuck, todayMin: days[days.length - 1].minutes };
  }

  const api = {
    OPS, OP_KEYS, FAST_MS_TAP, FAST_MS_VOICE, MASTERED,
    makeFact, factFromKey, allFacts, levelFacts, maxFor, checkLevelUps, difficulty, newState, factState, status, record, recordSkip,
    buildRound, buildPlacement, recordPlacement, hint, sayFact, parseSpoken, summary, dayKey
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Engine = api;
})(typeof self !== 'undefined' ? self : this);
