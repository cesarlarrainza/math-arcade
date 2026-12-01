/* Math Arcade game layer: worlds, levels, XP, ranks, combos, stars and cheers.
   Sits on top of the practice engine. Practice still drills his weak facts; this turns progress into a game. */
(function (root) {
  'use strict';
  const E = root.Engine || (typeof require !== 'undefined' ? require('./engine.js') : null);

  // ---------- worlds and levels ----------
  // Each operation is a world. Its levels follow the same order the engine teaches in.
  const LEVELS = {
    add: [
      { name: '+1s', test: (a, b) => Math.min(a, b) === 1 },
      { name: '+2s', test: (a, b) => Math.min(a, b) === 2 },
      { name: 'Doubles', test: (a, b) => a === b },
      { name: 'Ten pairs', test: (a, b) => a + b === 10 },
      { name: 'Near doubles', test: (a, b) => Math.abs(a - b) === 1 },
      { name: '+9s', test: (a, b) => Math.max(a, b) === 9 },
      { name: '+8s', test: (a, b) => Math.max(a, b) === 8 },
      { name: 'Boss level', boss: true, test: () => true }
    ],
    mul: [
      { name: '×1s', test: (a, b) => Math.min(a, b) === 1 },
      { name: '×2s', test: (a, b) => Math.min(a, b) === 2 },
      { name: '×5s', test: (a, b) => Math.min(a, b) === 5 },
      { name: '×9s and small squares', test: (a, b) => Math.max(a, b) === 9 || (a === b && a <= 5) },
      { name: '×3s', test: (a, b) => Math.min(a, b) === 3 },
      { name: '×4s', test: (a, b) => Math.min(a, b) === 4 },
      { name: 'Big squares', test: (a, b) => a === b },
      { name: 'Boss level', boss: true, test: () => true }
    ]
  };
  LEVELS.sub = [
    { name: 'Take away 1', test: (a, b) => Math.min(a, b) === 1 },
    { name: 'Take away 2', test: (a, b) => Math.min(a, b) === 2 },
    { name: 'Half of doubles', test: (a, b) => a === b },
    { name: 'Ten pairs', test: (a, b) => a + b === 10 },
    { name: 'Near doubles', test: (a, b) => Math.abs(a - b) === 1 },
    { name: '9 families', test: (a, b) => Math.max(a, b) === 9 },
    { name: '8 families', test: (a, b) => Math.max(a, b) === 8 },
    { name: 'Boss level', boss: true, test: () => true }
  ];
  LEVELS.div = [
    { name: '÷1 and same-number', test: (a, b) => Math.min(a, b) === 1 },
    { name: '÷2 family', test: (a, b) => Math.min(a, b) === 2 },
    { name: '÷5 family', test: (a, b) => Math.min(a, b) === 5 },
    { name: '÷9 and small squares', test: (a, b) => Math.max(a, b) === 9 || (a === b && a <= 5) },
    { name: '÷3 family', test: (a, b) => Math.min(a, b) === 3 },
    { name: '÷4 family', test: (a, b) => Math.min(a, b) === 4 },
    { name: 'Big squares', test: (a, b) => a === b },
    { name: 'Boss level', boss: true, test: () => true }
  ];
  const BONUS = [
    { name: '10s', test: (a, b) => a === 10 || b === 10 },
    { name: '11s', test: (a, b) => Math.max(a, b) === 11 },
    { name: '12s', boss: true, test: () => true }
  ];

  function levelOf(op, a, b) {
    if (a > 9 || b > 9) { return 100 + BONUS.findIndex(l => l.test(a, b)); }
    return LEVELS[op].findIndex(l => l.test(a, b));
  }

  // Full world map for one operation: every level with its facts and status.
  function world(state, op) {
    const max = E.maxFor(state, op);
    const levels = LEVELS[op].map((l, i) => ({ idx: i, name: l.name, boss: !!l.boss, bonus: false, facts: [] }));
    const bonus = BONUS.map((l, i) => ({ idx: 100 + i, name: l.name, boss: !!l.boss, bonus: true, facts: [] }));
    E.allFacts(op, 12).forEach(f => {
      const li = levelOf(op, f.a, f.b);
      (li >= 100 ? bonus[li - 100] : levels[li]).facts.push(f);
    });
    const all = levels.concat(bonus);
    all.forEach(l => {
      l.mastered = l.facts.filter(f => E.status(state, f.key) === 'green').length;
      l.total = l.facts.length;
      l.beaten = l.total > 0 && l.mastered === l.total;
    });
    const main = all.filter(l => !l.bonus);
    const bonusOpen = max === 12;
    const current = main.find(l => !l.beaten) || (bonusOpen ? bonus.find(l => !l.beaten) : null) || null;
    let n = 0;
    all.forEach(l => { l.number = ++n; l.locked = l.bonus && !bonusOpen; l.current = l === current; });
    return { op, levels: all, main, bonus, bonusOpen, current, beatenCount: all.filter(l => l.beaten && !l.locked).length };
  }

  // Which levels were beaten that weren't before (call with a snapshot taken before the round).
  function beatenKeys(state) {
    const out = {};
    E.OP_KEYS.forEach(op => world(state, op).levels.forEach(l => { if (l.beaten && !l.locked) out[op + ':' + l.idx] = true; }));
    return out;
  }
  function newlyBeaten(before, state) {
    const now = beatenKeys(state), out = [];
    Object.keys(now).forEach(k => {
      if (!before[k]) {
        const [op, idx] = k.split(':');
        const l = world(state, op).levels.find(x => x.idx === +idx);
        out.push({ op, name: l.name, number: l.number, boss: l.boss });
      }
    });
    return out;
  }

  // ---------- XP, combos, ranks ----------
  const XP_RIGHT = 5, XP_FAST = 5;
  function xpFor(correct, fast, combo) {
    if (!correct) return 0;
    let xp = XP_RIGHT + (fast ? XP_FAST : 0);
    if (combo >= 3) xp += Math.min(10, combo); // combo bonus, capped
    return xp;
  }

  // Rank is earned by mastery only: how many facts are mastered right now (fast and right).
  // XP is just the score. Out of 324 facts from 1 to 9 (all four worlds), 576 through 12.
  const RANKS = [
    { name: 'Rookie', facts: 0 },
    { name: 'Rising Star', facts: 25 },
    { name: 'Pro', facts: 80 },
    { name: 'All-Star', facts: 160 },
    { name: 'Champion', facts: 250 },
    { name: 'Legend', facts: 324 },
    { name: 'Math Master', facts: 576 }
  ];
  function masteredCount(state) {
    let n = 0;
    E.OP_KEYS.forEach(op => E.allFacts(op, 12).forEach(f => { if (E.status(state, f.key) === 'green') n++; }));
    return n;
  }
  // Accepts a state object or a mastered-fact count.
  function rank(stateOrCount) {
    const m = typeof stateOrCount === 'number' ? stateOrCount : masteredCount(stateOrCount || {});
    let i = 0;
    while (i + 1 < RANKS.length && m >= RANKS[i + 1].facts) i++;
    const cur = RANKS[i], next = RANKS[i + 1] || null;
    return {
      index: i, name: cur.name, next: next ? next.name : null, mastered: m,
      toNext: next ? next.facts - m : 0,
      progress: next ? (m - cur.facts) / (next.facts - cur.facts) : 1
    };
  }

  // 1 to 3 stars for a round. Finishing always earns at least one.
  function stars(asked, correct, fast) {
    if (!asked) return 0;
    const acc = correct / asked, quick = fast / asked;
    if (acc >= 0.9 && quick >= 0.7) return 3;
    if (acc >= 0.75) return 2;
    return 1;
  }

  // ---------- cheers ----------
  const CHEERS = {
    fast: ['Nice!', 'Boom!', 'Lightning fast!', 'Too easy!', 'Smooth!', 'Nailed it!', 'Yes!', 'Quick hands!', 'Crushed it!', 'Like a pro!'],
    right: ['Got it!', 'Right!', 'Good work!', 'That’s it!', 'Correct!', 'You got this!'],
    fixed: ['Now you’ve got it!', 'That’s the one!', 'Locked in!', 'Remember that one!'],
    combo: { 3: 'Combo x3!', 5: 'Combo x5! On fire!', 8: 'Combo x8! Unstoppable!', 10: 'Combo x10! Legendary!', 15: 'Combo x15! Are you a calculator?', 20: 'Perfect round combo!' }
  };
  let lastCheer = '';
  function cheer(kind, combo, rand) {
    rand = rand || Math.random;
    if (kind !== 'fixed' && CHEERS.combo[combo]) return (lastCheer = CHEERS.combo[combo]);
    const list = CHEERS[kind] || CHEERS.right;
    let pick = list[Math.floor(rand() * list.length)];
    if (pick === lastCheer && list.length > 1) pick = list[(list.indexOf(pick) + 1) % list.length];
    return (lastCheer = pick);
  }

  // Round-end headline: always encouraging, honest about what happened.
  function roundMessage(starCount, accuracy, fast, missedCount) {
    if (starCount === 3) return accuracy === 100 ? 'Perfect round. Absolute legend.' : 'Three stars! You were flying.';
    if (starCount === 2) return fast >= 10 ? 'Solid round. Speed is coming.' : 'Good round. Keep stacking those wins.';
    if (missedCount >= 5) return 'Tough round, and you finished it. That’s how you get better.';
    return 'Round done. Every round makes you faster.';
  }

  // Facts still to master in the current level of each operation (what rounds should focus on).
  function focusKeys(state, ops) {
    const keys = [];
    ops.forEach(op => { const w = world(state, op); if (w.current) w.current.facts.forEach(f => { if (E.status(state, f.key) !== 'green') keys.push(f.key); }); });
    return keys;
  }

  const api = { focusKeys, masteredCount, LEVELS, BONUS, levelOf, world, beatenKeys, newlyBeaten, xpFor, RANKS, rank, stars, cheer, CHEERS, roundMessage };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Game = api;
})(typeof self !== 'undefined' ? self : this);
