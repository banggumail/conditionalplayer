export function backgroundNoiseBlend(backgroundColor: string): "screen" | "multiply" {
  const channels = /^#[a-f0-9]{6}$/i.test(backgroundColor) ? backgroundColor.slice(1).match(/.{2}/g)!.map(value => parseInt(value, 16)) : [255, 255, 255];
  return (channels[0] * 299 + channels[1] * 587 + channels[2] * 114) / 1000 < 145 ? "screen" : "multiply";
}

export function backgroundNoiseImage(strength: number, backgroundColor = "#ffffff"): string {
  const opacity = (Number.isFinite(strength) ? Math.min(100, Math.max(0, strength)) : 18) / 100;
  if (opacity === 0) return "none";
  const dark = backgroundNoiseBlend(backgroundColor) === "screen";
  const ink = dark ? "#ffffff" : "#060606";
  const tonerOpacity = Math.min(1, opacity * .55 / (dark ? .32 : .28));
  // Match poster.html's paper grain and sparse toner specks using a static, seamless tile.
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='512' height='512' viewBox='0 0 512 512'><defs><filter id='grain' x='0' y='0' width='100%' height='100%'><feTurbulence type='fractalNoise' baseFrequency='.85' numOctaves='3' seed='7' stitchTiles='stitch'/><feColorMatrix type='saturate' values='0'/><feComponentTransfer><feFuncA type='table' tableValues='0 .55'/></feComponentTransfer></filter><filter id='toner' x='0' y='0' width='100%' height='100%' color-interpolation-filters='sRGB'><feTurbulence type='fractalNoise' baseFrequency='.5 .9' numOctaves='2' seed='17' stitchTiles='stitch' result='t'/><feColorMatrix in='t' type='matrix' values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 60 0 0 0 -46.2' result='tm'/><feFlood flood-color='${ink}' result='ink'/><feComposite in='ink' in2='tm' operator='in'/></filter></defs><rect width='512' height='512' filter='url(#toner)' opacity='${tonerOpacity}'/><rect width='512' height='512' filter='url(#grain)' opacity='${opacity}'/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
