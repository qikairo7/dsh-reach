import { activeDeadline, newerDeadline } from '../../src/cooldownPolicy.ts';

type Delay = 1 | 2;
let now = 0;
let first = 0;
let second = 0;
let latest = 0;
let otherDeadline = 0;
let independent = true;

export function writeA(duration: Delay) {
  if (first === 0 && now < 3) {
    first = now + duration;
    latest = newerDeadline(latest, first);
  }
}

export function writeB(duration: Delay) {
  if (second === 0 && now < 3) {
    second = now + duration;
    latest = newerDeadline(latest, second);
  }
}

export function advance() {
  if (now < 4) {
    now += 1;
    latest = activeDeadline(latest, now);
  }
}

export function useDifferentKey() {
  const previous = latest;
  otherDeadline = now + 1;
  independent = independent && latest === previous && otherDeadline > now;
}

export const longestDeadline = () => (first <= now || latest >= first) && (second <= now || latest >= second);
export const expiresOnTime = () => (latest === 0 || latest > now) && (latest === 0 || latest === first || latest === second);
export const independentKey = () => independent;
