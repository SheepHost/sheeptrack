/** Spring (stiffness 300, damping 30 - CDC "Ressort") sampled into a CSS linear() easing for Web Animations. */
export interface Spring { easing: string; duration: number }
const cache = new Map<string, Spring>();

export function spring(stiffness = 300, damping = 30, mass = 1): Spring {
  const key = `${stiffness}/${damping}/${mass}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const dt = 1 / 120;
  let x = 1, v = 0, t = 0;               // x = remaining distance to the target, starts at 1
  const pts: number[] = [0];
  let settled = 0;
  while (t < 2 && settled < 12) {
    v += ((-stiffness * x - damping * v) / mass) * dt;
    x += v * dt; t += dt;
    if (Math.round(t / dt) % 2 === 0) pts.push(+(1 - x).toFixed(4));
    settled = Math.abs(x) < 0.002 && Math.abs(v) < 0.01 ? settled + 1 : 0;
  }
  pts.push(1);
  const out = { easing: `linear(${pts.join(', ')})`, duration: Math.round(t * 1000) };
  cache.set(key, out);
  return out;
}
