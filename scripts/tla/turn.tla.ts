import { fetchCacheAccess, canRetainDocument, endsTurn, reusableInTurn, reuseMissing } from '../../src/turnPolicy.ts';

type Session = 'a' | 'b';
type Page = 'public' | 'private';
type Slot = 1 | 2;
type Read = 1 | 2 | 3 | 4 | 5;
type Status = 404 | 410 | 429 | 503;
type Origin = 'search' | 'fetch';

const MAX_STEPS = 5;
const TTL = 2;

let steps = 0;
let activeA = 0;
let activeB = 0;
let aActive = false;
let bActive = false;
let aGeneration = 0;
let bGeneration = 0;
let aDoc: Page | undefined = undefined;
let bDoc: Page | undefined = undefined;
let aStamp = 0;
let bStamp = 0;
let aReading: Read | undefined = undefined;
let bReading: Read | undefined = undefined;
let aReadingSlot: Slot | undefined = undefined;
let bReadingSlot: Slot | undefined = undefined;
let aNextRead: Read = 1;
let bNextRead: Read = 1;
let isolated = true;
let documentOwned = true;
let reusable = true;
let retryable = true;
let cacheIsolated = true;

function active(session: Session) {
  return session === 'a' ? aActive : bActive;
}

function generation(session: Session) {
  return session === 'a' ? aGeneration : bGeneration;
}

function turn(session: Session) {
  return session === 'a' ? activeA : activeB;
}

function document(session: Session) {
  return session === 'a' ? aDoc : bDoc;
}

function stamp(session: Session) {
  return session === 'a' ? aStamp : bStamp;
}

function reading(session: Session) {
  return session === 'a' ? aReading : bReading;
}

function readingSlot(session: Session) {
  return session === 'a' ? aReadingSlot : bReadingSlot;
}

function advanceRead(read: Read): Read {
  if (read === 1) return 2;
  if (read === 2) return 3;
  if (read === 3) return 4;
  return 5;
}

function clear(session: Session) {
  if (session === 'a') {
    aDoc = undefined;
    aStamp = 0;
    aReading = undefined;
    aReadingSlot = undefined;
    aGeneration += 1;
  } else {
    bDoc = undefined;
    bStamp = 0;
    bReading = undefined;
    bReadingSlot = undefined;
    bGeneration += 1;
  }
}

function start(session: Session, turn: Slot) {
  if (steps >= MAX_STEPS) return;
  steps += 1;
  clear(session);
  if (session === 'a') {
    activeA = turn;
    aActive = true;
  } else {
    activeB = turn;
    bActive = true;
  }
}

function finish(session: Session, turn: Slot) {
  if (steps >= MAX_STEPS) return;
  steps += 1;
  const current = session === 'a' ? activeA : activeB;
  const previous = current;
  const enabled = active(session);
  if (endsTurn(current, turn)) {
    if (session === 'a') {
      activeA = 0;
      aActive = false;
    } else {
      activeB = 0;
      bActive = false;
    }
    clear(session);
  }
  const after = session === 'a' ? activeA : activeB;
  if (after !== (enabled && previous === turn ? 0 : previous)) isolated = false;
}

function dispose(session: Session) {
  if (steps >= MAX_STEPS) return;
  steps += 1;
  if (session === 'a') {
    activeA = 0;
    aActive = false;
  } else {
    activeB = 0;
    bActive = false;
  }
  clear(session);
}

function beginRead(session: Session, slot: Slot, page: Page, origin: Origin) {
  if (steps >= MAX_STEPS || !active(session)) return;
  const policy = fetchCacheAccess(page === 'public', true);
  if (page === 'private' && policy !== 'bypass') cacheIsolated = false;
  if (page === 'public' && policy !== 'enabled') cacheIsolated = false;
  if (fetchCacheAccess(page === 'public', false) !== (page === 'public' ? 'enabled' : 'disabled')) cacheIsolated = false;
  if (origin !== 'fetch' || policy !== 'enabled') return;
  steps += 1;
  if (session === 'a') {
    aReading = aNextRead;
    aReadingSlot = slot;
    aNextRead = advanceRead(aNextRead);
  } else {
    bReading = bNextRead;
    bReadingSlot = slot;
    bNextRead = advanceRead(bNextRead);
  }
}

function finishRead(session: Session, read: Read, slot: Slot, cancelled: boolean) {
  if (steps >= MAX_STEPS) return;
  steps += 1;
  const pending = reading(session);
  const pendingSlot = readingSlot(session);
  const owner = pending === read && pendingSlot === slot;
  const retain = canRetainDocument(active(session), owner, cancelled);
  const allowed = active(session) && owner && !cancelled;
  documentOwned = documentOwned && retain === allowed;
  if (owner) {
    if (session === 'a') {
      aReading = undefined;
      aReadingSlot = undefined;
    } else {
      bReading = undefined;
      bReadingSlot = undefined;
    }
  }
  if (owner) {
    if (reading(session) !== undefined || readingSlot(session) !== undefined) documentOwned = false;
  } else if (reading(session) !== pending || readingSlot(session) !== pendingSlot) documentOwned = false;
  if (!retain) return;
  if (session === 'a') {
    aDoc = 'public';
    aStamp = aGeneration;
  } else {
    bDoc = 'public';
    bStamp = bGeneration;
  }
}

function observeDocument(session: Session, source: Session, age: -1 | 0 | 1 | 2 | 3, cancelled: boolean) {
  if (steps >= MAX_STEPS) return;
  steps += 1;
  const owned = session === source && active(session) && document(source) === 'public' && stamp(source) === generation(source);
  const reuse = owned && reusableInTurn(age, TTL, cancelled);
  const allowed = owned && !cancelled && age >= 0 && age < TTL;
  reusable = reusable && reuse === allowed;
}

function observeMissing(session: Session, source: Session, sourceTurn: Slot, status: Status, age: -1 | 0 | 1 | 2 | 3, cancelled: boolean) {
  if (steps >= MAX_STEPS) return;
  steps += 1;
  const owned = session === source && active(session) && turn(session) === sourceTurn;
  const reuse = owned && reuseMissing(status, age, TTL, cancelled);
  const transient = status === 429 || status === 503;
  const permanent = status === 404 || status === 410;
  retryable = retryable && (!transient || !reuse);
  if (permanent) reusable = reusable && reuse === (owned && !cancelled && age >= 0 && age < TTL);
}

export function startTurn(session: Session, turn: Slot) {
  start(session, turn);
}

export function finishTurn(session: Session, turn: Slot) {
  finish(session, turn);
}

export function disposeSession(session: Session) {
  dispose(session);
}

export function beginDocumentRead(session: Session, slot: Slot, page: Page, origin: Origin) {
  beginRead(session, slot, page, origin);
}

export function completeDocumentRead(session: Session, read: Read, slot: Slot, cancelled: boolean) {
  finishRead(session, read, slot, cancelled);
}

export function observeRetentionPolicy(active: boolean, owner: boolean, cancelled: boolean) {
  if (steps >= MAX_STEPS) return;
  steps += 1;
  const retain = canRetainDocument(active, owner, cancelled);
  documentOwned = documentOwned && retain === (active && owner && !cancelled);
}

export function observeDocumentReuse(session: Session, source: Session, age: -1 | 0 | 1 | 2 | 3, cancelled: boolean) {
  observeDocument(session, source, age, cancelled);
}

export function observeMissingReuse(
  session: Session,
  source: Session,
  sourceTurn: Slot,
  status: Status,
  age: -1 | 0 | 1 | 2 | 3,
  cancelled: boolean,
) {
  observeMissing(session, source, sourceTurn, status, age, cancelled);
}

export const sessionAndTurnIsolated = () => isolated;
export const publicDocumentOwnerOnly = () => documentOwned;
export const boundedTurnReuse = () => reusable;
export const transientFailuresRetry = () => retryable;

export const privateRequestBypassesCache = () => cacheIsolated;
