// Use only measured points. Give each row its own time axis and skip
// unbounded chains. A dot denotes an instant, never a duration estimate.
export function timelines(rows) {
  const panels = [];
  const get = (p) => rows.find((r) => r.program === p && r.witness?.status === 'PASS')?.detail;
  const r = get('R'),
    t = get('T'),
    a = get('A');
  if (r?.firstDistinctPair && r.first.length >= 2)
    panels.push([
      'Research   /   preceding provider spans and first source calls',
      r.first.slice(0, 2).map((v, i) => ['Reader ' + (i + 1), v.precedingStart, v.precedingEnd, v.handler]),
    ]);
  if (t?.gate)
    panels.push([
      'Teams   /   dependency replies and delivery',
      [
        ['Predecessor 1', t.completed[0][1]],
        ['Predecessor 2', t.completed[1][1]],
        ['Summary claim', t.claim[0]],
        ['Summary submit', t.summary[0]],
        ['Lead reply', t.delivery[1]],
      ],
    ]);
  if (a?.retireMs.length)
    panels.push([
      'Agensh   /   admission cutoff and retirement declarations',
      [['Cutoff', a.cutoffMs], ...a.retireMs.map((x, i) => ['Retirement ' + (i + 1), x])],
    ]);
  let y = 40;
  const svg = [];
  const label = (x, y, text, size = 15) =>
    svg.push('<text x="' + x + '" y="' + y + '" font-size="' + size + '">' + text + '</text>');
  label(24, 32, '#414   /   Observed events in seconds from each start', 21);
  label(
    24,
    58,
    'Blue bars span provider exchanges. Orange dots mark calls, replies or the cutoff. Space between events is unattributed.',
  );
  for (const [title, list] of panels) {
    const times = list.flatMap((x) => x.slice(1));
    if (!times.every(Number.isSafeInteger)) continue;
    const max = Math.max(...times),
      min = Math.min(...times);
    if (!(max > min && min >= 0)) continue;
    const x = (n) => 166 + (596 * (n - min)) / (max - min);
    y += 64;
    label(24, y, title, 18);
    for (const [k, ...vs] of list) {
      y += 35;
      label(24, y, k);
      svg.push('<path stroke="#d1d9df" d="M166 ' + (y - 5) + 'h596"/>');
      if (vs.length === 3)
        svg.push(
          '<path stroke="#1d6796" stroke-width="10" d="M' + x(vs[0]) + ' ' + (y - 5) + 'H' + x(vs[1]) + '"/>',
        );
      svg.push('<circle fill="#b44c16" r="5" cx="' + x(vs.at(-1)) + '" cy="' + (y - 5) + '"/>');
      label(786, y, vs.map((n) => (n / 1000).toFixed(3)).join('   '), 14);
    }
  }
  if (y === 40) return null;
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1040 ' +
      (y + 30) +
      '" width="1040" height="' +
      (y + 30) +
      '"><rect width="100%" height="100%" fill="#fafafa"/><g font-family="sans-serif" fill="#172e46">',
    ...svg,
    '</g></svg>',
  ].join('\n');
}
