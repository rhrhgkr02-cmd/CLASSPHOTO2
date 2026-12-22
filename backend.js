/* =========================================================
   PHOTO BOOTH ✦ 저장소 연결 (backend.js)
   - config.js에 Apps Script 주소가 있으면 → 선생님 '각자'의 구글 드라이브에 저장 (실제 운영)
   - 주소가 없으면 → '부스 모드' : 이 기기(브라우저) 안에 저장 → 같은 기기 선생님 모드에서 인쇄
   ========================================================= */
const SCRIPT_URL = String(window.PHOTOBOOTH_CONFIG?.APPS_SCRIPT_URL || '').trim().replace(/\/+$/, '');
export const MODE = /^https:\/\/script\.google\.com\/.+\/exec$/.test(SCRIPT_URL) ? 'remote' : 'local';
export const TEST_PASSWORD = String(window.PHOTOBOOTH_CONFIG?.BOOTH_PASSWORD || '0000');
const CODE_DAYS = 2;   // 입장 코드 유효 기간 (48시간)

function fail(code) { const e = new Error(code); e.code = code; return e; }
const blobToDataURL = b => new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(f.result); f.onerror = rej; f.readAsDataURL(b); });
/* 목록용 작은 썸네일 (긴 변 360px, JPEG) — 목록을 빠르게 띄우려고 업로드할 때 함께 보냄 */
async function makeThumb(blob) {
  try {
    const bmp = await createImageBitmap(blob);
    const s = Math.min(1, 360 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * s)); c.height = Math.max(1, Math.round(bmp.height * s));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    if (bmp.close) bmp.close();
    return c.toDataURL('image/jpeg', 0.75);
  } catch (e) { return ''; }
}

/* ---------- 1. 실제 운영: Google Apps Script ---------- */
async function call(action, data = {}, timeout = 60000) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeout);
  try {
    let res;
    try {
      res = await fetch(SCRIPT_URL, {
        method: 'POST', redirect: 'follow', signal: ctl.signal,
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },   // 이 형식이어야 브라우저가 바로 보낼 수 있어요
        body: JSON.stringify({ action, ...data })
      });
    } catch (e) { throw fail('NETWORK'); }
    if (!res.ok) throw fail('NETWORK');
    let j; try { j = await res.json(); } catch (e) { throw fail(ctl.signal.aborted ? 'NETWORK' : 'SERVER'); }
    if (!j.ok) throw fail(j.error || 'SERVER');
    return j;
  } finally { clearTimeout(timer); }
}
const sleepMs = ms => new Promise(r => setTimeout(r, ms));

/* ---------- 1-a. Google 로그인 (선생님만) ----------
   이 화면은 일회용 인증 코드만 서버에 전달합니다. Google 토큰은 브라우저로 오지 않습니다.
   로그인 정보는 이 탭에서만 유지되고(sessionStorage) 탭을 닫으면 사라집니다. */
const ss = {
  get(k) { try { return JSON.parse(sessionStorage.getItem(k)); } catch (e) { return null; } },
  set(k, v) { try { v == null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
};
const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomText = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
export const google = {
  account: () => ss.get('cpd_google'),                    // { s, email } 또는 null
  forget: () => ss.set('cpd_google', null),
  async start(consent) {
    const c = await call('config');
    const here = location.origin + location.pathname.replace(/index\.html$/, '');
    if (here !== c.redirectUri) throw fail('WRONG_SITE');
    const verifier = randomText(), state = randomText();
    const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    ss.set('cpd_oauth', { verifier, state });
    if (!ss.get('cpd_oauth')) throw fail('NO_STORAGE');
    location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
      client_id: c.clientId, redirect_uri: c.redirectUri, response_type: 'code',
      scope: 'openid email https://www.googleapis.com/auth/drive.file',
      access_type: 'offline', prompt: consent ? 'consent' : 'select_account',
      state, code_challenge: challenge, code_challenge_method: 'S256'
    }));
  },
  /* Google에서 돌아왔을 때: 요청한 그 화면이 맞는지(state) 확인한 뒤 코드를 서버로 전달 */
  async finish(params) {
    const saved = ss.get('cpd_oauth'); ss.set('cpd_oauth', null);
    if (params.get('error')) throw fail(params.get('error') === 'access_denied' ? 'GOOGLE_CANCELLED' : 'GOOGLE_LOGIN_FAILED');
    if (!saved || !params.get('state') || saved.state !== params.get('state')) throw fail('GOOGLE_LOGIN_FAILED');
    const j = await call('googleLogin', { code: params.get('code'), verifier: saved.verifier });
    ss.set('cpd_google', { s: j.session, email: j.email });
    return j;
  },
  async rooms() { return (await call('rooms', { s: google.account()?.s })).rooms; },
  async logout() { const a = google.account(); google.forget(); if (a) await call('logout', { s: a.s }).catch(() => {}); },
  async disconnect(auth) { await call('disconnect', auth); google.forget(); }
};

/* ---------- 1-b. 보관함: 전송이 끝날 때까지 사진을 이 기기에 안전하게 보관 ----------
   서버가 '저장 완료'를 확인해 줄 때만 지웁니다. 페이지를 닫았다 열어도 이어서 보냅니다. */
const outMem = new Map();
let outP = null;
function outDB() {
  if (!outP) outP = new Promise(res => {
    try {
      const r = indexedDB.open('classphoto-drive-outbox', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('photos', { keyPath: 'uid' });
      r.onsuccess = () => res(r.result); r.onerror = r.onblocked = () => res(null);
    } catch (e) { res(null); }
  });
  return outP;
}
async function outRun(mode, fn) {
  const db = await outDB(); if (!db) return undefined;
  return new Promise((res, rej) => { const t = db.transaction('photos', mode), q = fn(t.objectStore('photos')); t.oncomplete = () => res(q.result); t.onerror = t.onabort = () => rej(t.error); });
}
/* 파일은 바이트로 저장 (일부 아이폰·아이패드에서 Blob 저장이 불안정하기 때문) */
const box = {
  async put(p) { try { if (await outDB()) { await outRun('readwrite', s => s.put(p)); outMem.delete(p.uid); return true; } } catch (e) {} outMem.set(p.uid, p); return false; },
  async del(uid) { outMem.delete(uid); try { await outRun('readwrite', s => s.delete(uid)); } catch (e) {} },
  async get(uid) { if (outMem.has(uid)) return outMem.get(uid); try { return await outRun('readonly', s => s.get(uid)); } catch (e) { return undefined; } },
  async all() { let l = []; try { l = (await outRun('readonly', s => s.getAll())) || []; } catch (e) {} return [...l, ...outMem.values()].sort((a, b) => a.created - b.created); }
};
const FINAL_ERRORS = ['BAD_CODE', 'BAD_IMAGE'];            // 다시 보내도 소용없는 오류
const KEEP_MS = 48 * 36e5;                                  // 끝내 못 보낸 사진도 48시간 뒤에는 이 기기에서 삭제
const inflight = new Map();
/* 한 장 보내기. 같은 사진을 동시에 두 번 보내지 않음 */
function sendOne(uid) {
  if (inflight.has(uid)) return inflight.get(uid);
  const job = (async () => {
    const p = await box.get(uid); if (!p) throw fail('NOT_FOUND');
    const attempt = p.attempt || 0;
    p.attempt = attempt + 1; await box.put(p);              // 보내기 '전에' 기록 → 도중에 꺼져도 재전송임을 알 수 있음
    const image = await blobToDataURL(new Blob([p.bytes], { type: p.type }));
    const j = await call('upload', { uid, attempt, code: p.code, key: p.key, layout: p.layout, style: p.style, copies: p.copies, image, thumb: p.thumb }, 120000);
    await box.del(uid);
    return j;
  })().finally(() => inflight.delete(uid));
  inflight.set(uid, job);
  return job;
}
export const outbox = {
  async add({ code, key, blob, layout, style, copies }) {
    const uid = crypto.randomUUID ? crypto.randomUUID() : randomText().slice(0, 32).replace(/_/g, '-');
    const p = { uid, code, key, layout, style, copies: copies || 1, type: blob.type, bytes: await blob.arrayBuffer(), thumb: await makeThumb(blob), created: Date.now(), attempt: 0 };
    return { uid, safe: await box.put(p) };                 // safe: 페이지를 닫아도 남는 곳에 저장됐는지
  },
  /* 화면에서 기다리는 전송: 실패하면 간격을 늘려 가며 최대 5번 */
  async send(uid, onRetry) {
    let last;
    for (let i = 0; i < 5; i++) {
      try { return await sendOne(uid); }
      catch (e) {
        last = e;
        if (FINAL_ERRORS.includes(e.code)) throw e;
        if (['DRIVE_DISCONNECTED', 'DRIVE_FULL', 'DRIVE_BLOCKED', 'QUOTA', 'TOO_MANY_UPLOADS'].includes(e.code)) throw e;  // 선생님이 해결해야 함 → 보관만
        if (i < 4) { if (onRetry) onRetry(i + 2); await sleepMs(Math.min(12000, 1500 * 2 ** i) + Math.random() * 1000); }
      }
    }
    throw last;
  },
  remove: uid => box.del(uid),
  /* 다시 보내기 전에 장수·코드가 바뀌었으면 반영 */
  async patch(uid, changes) { const p = await box.get(uid); if (!p) return false; await box.put(Object.assign(p, changes, { dead: false })); return true; },
  /* wait: 자동으로 다시 보낼 사진 / dead: 입장 코드가 끝나 새 코드가 필요한 사진 */
  async count() { const l = await box.all(); return { wait: l.filter(p => !p.dead).length, dead: l.filter(p => p.dead).length }; },
  async reassign(code, key) { for (const p of await box.all()) if (p.dead) await box.put(Object.assign(p, { code, key, dead: false, attempt: 0 })); },
  async clearDead() { for (const p of await box.all()) if (p.dead) await box.del(p.uid); },
  /* 밀린 사진 조용히 다시 보내기 */
  async flush() {
    const r = { sent: [], error: null };
    for (const p of await box.all()) {
      if (Date.now() - p.created > KEEP_MS) { await box.del(p.uid); continue; }
      if (p.dead || inflight.has(p.uid)) continue;
      try { await sendOne(p.uid); r.sent.push(p.uid); }
      catch (e) {
        if (e.code === 'BAD_CODE') { const q = await box.get(p.uid); if (q) await box.put(Object.assign(q, { dead: true })); }
        else if (e.code === 'BAD_IMAGE') await box.del(p.uid);
        else { r.error = e; if (e.code === 'NETWORK') break; }
      }
    }
    return r;
  }
};

/* auth = { s: 로그인, room: 방ID, k: 방 열쇠 } — 선생님 기능은 모두 이걸 함께 보냄 */
const remote = {
  checkCode: (code, key) => call('checkCode', { code, key }),
  createRoom: (name, password, invite) => call('createRoom', { s: google.account()?.s, name, password, invite }),
  login: ({ name, password }) => call('login', { s: google.account()?.s, name, password }),
  createCode: auth => call('createCode', auth),
  deleteCode: (auth, code) => call('deleteCode', { ...auth, code }),
  deletePhoto: (auth, id) => call('deletePhoto', { ...auth, id }),
  setPrinted: (auth, id, printed) => call('setPrinted', { ...auth, id, printed }),
  setPrintedMany: (auth, ids, printed) => call('setPrintedMany', { ...auth, ids, printed }),
  setCopies: (auth, id, copies) => call('setCopies', { ...auth, id, copies }),
  thumbs: async (auth, ids) => (await call('thumbs', { ...auth, ids })).thumbs,
  /* 목록에는 글자 정보만 옴. 썸네일은 처음 보는 사진만, 원본은 인쇄·다운로드할 때만 따로 받음 */
  async list(auth, since) {
    const j = await call('list', { ...auth, since });
    if (j.same) return j;
    j.items.forEach(it => { it.full = null; it.open = 'https://drive.google.com/file/d/' + encodeURIComponent(it.id) + '/view'; });
    return j;
  },
  /* 원본 한 장 (권한 확인 후) — 한 번 받은 사진은 기억해 둠 */
  async getFull(auth, it) {
    if (it.full) return it.full;
    for (let i = 0; ; i++) {
      try { it.full = it.download = (await call('image', { ...auth, id: it.id })).data; return it.full; }
      catch (e) { if (i >= 2 || !['NETWORK', 'SERVER', 'BUSY'].includes(e.code)) throw e; await sleepMs(1500 * (i + 1)); }
    }
  }
};

/* ---------- 2. 부스 모드: 이 기기 안에 저장 (IndexedDB) ---------- */
const mem = { active: null, photos: new Map() };      // IndexedDB를 못 쓰는 환경용 예비 저장소
const ls = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return mem[k] ?? null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { mem[k] = v; } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { delete mem[k]; } }
};
let dbP = null;
function openDB() {
  if (!dbP) dbP = new Promise(res => {
    try {
      const r = indexedDB.open('classphoto-drive-booth', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('photos', { keyPath: 'id' });
      r.onsuccess = () => res(r.result); r.onerror = () => res(null);
    } catch (e) { res(null); }
  });
  return dbP;
}
const store = {
  async put(p) {
    const db = await openDB(); if (!db) { mem.photos.set(p.id, p); return; }
    await new Promise((res, rej) => { const t = db.transaction('photos', 'readwrite'); t.objectStore('photos').put(p); t.oncomplete = res; t.onerror = () => rej(t.error); });
  },
  async del(id) {
    const db = await openDB(); if (!db) { mem.photos.delete(id); return; }
    await new Promise((res, rej) => { const t = db.transaction('photos', 'readwrite'); t.objectStore('photos').delete(id); t.oncomplete = res; t.onerror = () => rej(t.error); });
  },
  async all() {
    const db = await openDB(); if (!db) return [...mem.photos.values()];
    return new Promise((res, rej) => { const r = db.transaction('photos').objectStore('photos').getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  }
};
const urlCache = new Map();
/* 코드 여러 개를 48시간씩 보관 (만료된 코드는 자동으로 사라짐) */
const localCodes = () => {
  const now = Date.now(), list = (ls.get('cpd_test_codes') || []).filter(c => now < c.expiresAt);
  const legacy = ls.get('cpd_test_active');                       // 이전 버전 호환
  if (legacy && now < legacy.expiresAt && !list.some(c => c.code === legacy.code)) list.push(legacy);
  return list.sort((a, b) => b.createdAt - a.createdAt);
};
const saveCodes = list => { ls.set('cpd_test_codes', list); ls.del('cpd_test_active'); };
const checkPw = a => { const pw = typeof a === 'object' && a ? a.password : a; if (pw !== TEST_PASSWORD) throw fail('WRONG_PASSWORD'); };
const LOCAL_ROOM = { id: 'local', name: '이 기기' };
const MAX_CODES = 10;
const local = {
  async checkCode(code) { const c = localCodes().find(c => c.code === String(code)); if (!c) throw fail('BAD_CODE'); return { ok: true, expiresAt: c.expiresAt }; },
  async upload({ code, blob, layout, style, copies }) {
    await local.checkCode(code);
    const id = 'p' + Date.now() + Math.random().toString(36).slice(2, 6);
    await store.put({ id, blob, created: Date.now(), code: String(code), layout, style, copies: copies || 1, printed: false });
    return { ok: true, id };
  },
  async login({ password }) { checkPw(password); return { ok: true, room: LOCAL_ROOM, codes: localCodes() }; },
  async createCode(pw) {
    checkPw(pw);
    const list = localCodes();
    if (list.length >= MAX_CODES) throw fail('TOO_MANY_CODES');
    let code; do { code = String(Math.floor(1000 + Math.random() * 9000)); } while (list.some(c => c.code === code));
    const c = { code, createdAt: Date.now(), expiresAt: Date.now() + CODE_DAYS * 864e5 };
    saveCodes([c, ...list]); return { ok: true, created: c, codes: localCodes() };
  },
  async deleteCode(pw, code) { checkPw(pw); saveCodes(localCodes().filter(c => c.code !== String(code))); return { ok: true, codes: localCodes() }; },
  async list(pw) {
    checkPw(pw);
    const items = (await store.all()).sort((a, b) => b.created - a.created).map(p => {
      if (!urlCache.has(p.id)) urlCache.set(p.id, URL.createObjectURL(p.blob));
      const u = urlCache.get(p.id);
      return { id: p.id, created: p.created, code: p.code, layout: p.layout, style: p.style, copies: p.copies || 1, printed: p.printed, thumb: u, full: u, download: u, open: u, local: true };
    });
    return { ok: true, room: LOCAL_ROOM, codes: localCodes(), items };
  },
  async setPrinted(pw, id, printed) {
    checkPw(pw);
    const p = (await store.all()).find(x => x.id === id); if (!p) throw fail('NOT_FOUND');
    p.printed = !!printed; await store.put(p); return { ok: true };
  },
  async setPrintedMany(pw, ids, printed) {
    checkPw(pw);
    for (const p of await store.all()) if (ids.includes(p.id)) { p.printed = !!printed; await store.put(p); }
    return { ok: true };
  },
  async setCopies(pw, id, copies) {
    checkPw(pw);
    const p = (await store.all()).find(x => x.id === id); if (!p) throw fail('NOT_FOUND');
    p.copies = Math.min(10, Math.max(1, Number(copies) || 1)); await store.put(p); return { ok: true };
  },
  async deletePhoto(pw, id) {
    checkPw(pw); await store.del(id);
    if (urlCache.has(id)) { URL.revokeObjectURL(urlCache.get(id)); urlCache.delete(id); }
    return { ok: true };
  }
};

local.getFull = async () => null;   // 부스 모드는 이미 원본을 가지고 있어서 따로 받을 필요가 없음
export const backend = MODE === 'remote' ? remote : local;

/* 오류 코드를 학생/선생님이 이해할 수 있는 문장으로 */
export function errorText(err) {
  switch (err && err.code) {
    case 'BAD_CODE': return '코드가 맞지 않거나 사용 기간이 끝났어요. 선생님께 다시 확인해 주세요.';
    case 'WRONG_SITE': return '사이트 주소 설정이 맞지 않아요. 관리자는 SITE_URL 값을 확인해 주세요.';
    case 'NO_STORAGE': return '이 브라우저가 저장을 막고 있어요. 시크릿 모드를 끄고 다시 해 주세요.';
    case 'GOOGLE_CANCELLED': return 'Google 연결을 취소했어요. 다시 하려면 버튼을 눌러 주세요.';
    case 'GOOGLE_LOGIN_FAILED': return 'Google 연결을 확인하지 못했어요. 버튼을 눌러 다시 해 주세요.';
    case 'NO_DRIVE_SCOPE': return 'Google 화면에서 드라이브 항목이 체크되지 않았어요. 다시 연결하면서 드라이브 권한을 꼭 체크해 주세요.';
    case 'NO_SESSION': return '로그인 시간이 끝났어요. Google 계정으로 다시 들어와 주세요.';
    case 'DRIVE_DISCONNECTED': return '선생님의 Google Drive 연결이 끊겼어요. 선생님께 알려 주세요.';
    case 'DRIVE_FULL': return '선생님의 Google Drive 용량이 가득 찼어요. 선생님께 알려 주세요.';
    case 'DRIVE_BLOCKED': return '학교·교육청 계정 정책으로 드라이브 저장이 막혀 있어요. 선생님께 알려 주세요.';
    case 'QUOTA': return '오늘 서버가 처리할 수 있는 양을 다 썼어요. 선생님께 알려 주세요.';
    case 'TOO_MANY_UPLOADS': return '한꺼번에 사진이 너무 많이 왔어요. 조금 뒤에 다시 보내 주세요.';
    case 'IN_PROGRESS': return '사진을 저장하고 있어요. 잠시만 기다려 주세요.';
    case 'WRONG_PASSWORD': return MODE === 'remote' ? '방 이름이나 비밀번호가 맞지 않아요.' : '비밀번호가 맞지 않아요.';
    case 'BAD_INVITE': return '가입 코드가 맞지 않아요. 관리자 선생님께 확인해 주세요.';
    case 'ROOM_EXISTS': return '이미 있는 방 이름이에요. 다른 이름을 써 주세요. (내 방이면 [입장하기]로)';
    case 'BAD_ROOM_NAME': return '방 이름은 2~30글자로 정해 주세요.';
    case 'WEAK_PASSWORD': return '비밀번호는 4자 이상으로 정해 주세요.';
    case 'BUSY': return '사용자가 많아 잠시 바빠요. 몇 초 뒤 다시 눌러 주세요.';
    case 'NOT_SETUP': return '서버 준비가 아직 안 됐어요. 관리자 선생님께 알려 주세요. (setup 실행 필요)';
    case 'NETWORK': return '인터넷 연결을 확인해 주세요. (와이파이)';
    case 'BAD_IMAGE': return '사진 파일에 문제가 있어요. 다시 시도해 주세요.';
    case 'TOO_MANY_CODES': return '코드는 최대 10개까지 만들 수 있어요. 안 쓰는 코드를 삭제해 주세요.';
    case 'NOT_FOUND': return '이미 삭제된 사진이에요.';
    default: return '잠시 문제가 생겼어요. 다시 시도해 주세요.';
  }
}
