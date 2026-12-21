// Pure cricket rules: no database, no network, so they are easy to test.
export const BUCKETS = ['0-5', '6-10', '11+'];
export const bucketOf = runs => (runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+');
// 10 for the right bucket, 3 for the neighbouring one.
export const pointsFor = (guess, runs) => {
  const gap = Math.abs(BUCKETS.indexOf(guess) - BUCKETS.indexOf(bucketOf(runs)));
  return gap === 0 ? 10 : gap === 1 ? 3 : 0;
};
export const isLegal = b => !b.extra; // wides and no-balls are re-bowled

export function summary(balls) {
  let runs = 0, wickets = 0, legal = 0;
  const batters = {}, bowlers = {};
  for (const b of balls) {
    runs += b.runs; legal += isLegal(b) ? 1 : 0; wickets += b.wicket ? 1 : 0;
    const bat = (batters[b.batter] ??= { runs: 0, balls: 0, out: false });
    const bowl = (bowlers[b.bowler] ??= { wickets: 0, runs: 0 });
    // A wide or no-ball here is exactly 1 extra run, not credited to the batter.
    if (!b.extra) bat.runs += b.runs;
    if (b.extra !== 'wide') bat.balls++;
    if (b.wicket) { bat.out = true; bowl.wickets++; }
    bowl.runs += b.runs;
  }
  return { runs, wickets, overs: `${Math.floor(legal / 6)}.${legal % 6}`, legal,
    runRate: legal ? +(runs * 6 / legal).toFixed(2) : 0, batters, bowlers };
}

const BAT = ['Arjun', 'Kabir', 'Rohan', 'Ishaan', 'Vivaan', 'Dev', 'Aditya', 'Neel', 'Yash', 'Sameer', 'Farhan'];
const BOWL = ['Marsh', 'Cole', 'Perera', 'Khan', 'Steyn'];

// Decide the next delivery from the balls of the current innings.
export function nextBall(balls, innings, rand = Math.random) {
  let s = summary(balls);
  if (s.wickets >= 10 || s.legal >= 120) { innings++; balls = []; s = summary(balls); }
  const over = Math.floor(s.legal / 6) + 1;
  let striker = 0, other = 1, next = 2;
  for (const [i, b] of balls.entries()) {
    if (b.wicket) striker = next++;
    else if (!b.extra && b.runs % 2) [striker, other] = [other, striker];
    const legalSoFar = balls.slice(0, i + 1).filter(isLegal).length;
    if (isLegal(b) && legalSoFar % 6 === 0) [striker, other] = [other, striker];
  }
  const r = rand();
  const extra = r < 0.03 ? 'wide' : r < 0.04 ? 'noball' : null;
  const wicket = !extra && r > 0.95;
  const runs = extra ? 1 : wicket ? 0 : [0, 0, 0, 1, 1, 1, 1, 2, 2, 3, 4, 4, 6][Math.floor(rand() * 13)];
  return { innings, over, ball: (s.legal % 6) + 1, batter: BAT[striker], bowler: BOWL[(over - 1) % 5], runs, extra, wicket };
}
