// 구글 드라이브 공개 폴더 → play/{id}.html + site/games.json
// 학생 생활 프로그램 갤러리 템플릿
// 사용: node scripts/sync.mjs   (외부 패키지 없음, Node 20+)

import { readFile, writeFile, readdir, unlink, mkdir, appendFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLAY_DIR = path.join(ROOT, "play");
const INBOX_DIR = path.join(ROOT, "inbox");
const GAMES_JSON = path.join(ROOT, "site", "games.json");
const REPORT_JSON = path.join(ROOT, "sync-report.json"); // 건너뛴 파일 목록 (사이트에는 올리지 않음)

// 파일 이름 끝이 "학번이름.html" 또는 (구글 설문이 붙이는 형식) "학번 - 이름.html" 이면 인식
const NAME_RE = /(?:^|\D)(\d{4,5})\s*(?:-\s*)?([가-힣][가-힣\s]*[가-힣])\s*\.html$/i; // 학번 4자리(3115) 또는 5자리(21214)
const ID_RE = /^\d{4,5}(-\d+)?$/;
const AI_CHAT_HOSTS = ["gemini.google.com", "chatgpt.com", "chat.openai.com", "claude.ai"];
const REASON_AI = "AI 대화 화면 저장본 (프로그램 파일 아님)";
const REASON_DUP = "같은 파일을 두 번 올림 (한 번만 게시)";
const REASON_OLD = "새 버전으로 교체됨 (옛 파일)";
const FIXES = {
  [REASON_AI]: "AI와 대화한 화면을 저장한 파일이에요. AI가 만들어 준 프로그램 코드를 HTML 파일로 내려받아(또는 복사해서 .html로 저장해) 다시 올려 주세요.",
  "파일명에서 학번을 찾지 못함": "파일 이름을 내 학번과 이름으로 저장해서 다시 올려 주세요. 예) 21214홍길동.html",
  "HTML 파일이 아님": "프로그램이 들어 있는 .html 파일로 다시 올려 주세요.",
  "내려받기 실패": "잠시 뒤 자동으로 다시 시도해요. 계속 보이면 선생님께 알려 주세요.",
};
const HEADERS = { "Accept-Language": "ko", "User-Agent": "Mozilla/5.0" };

// ---------- 분류 ----------
// 갤러리의 분류 단추와 같은 이름이어야 한다 (site/index.html 의 CATEGORIES)
const CATEGORIES = ["학습", "시간·일정", "돈 관리", "건강", "환경·안전", "생활 편의", "계산·도구"];
const DEFAULT_CATEGORY = "계산·도구";
// 학생이 <meta name="category" content="건강"> 처럼 직접 적을 때 받아 주는 다른 이름들
const CATEGORY_ALIASES = {
  공부: "학습", 교육: "학습", 시간: "시간·일정", 일정: "시간·일정", 시간관리: "시간·일정",
  돈: "돈 관리", 경제: "돈 관리", 돈관리: "돈 관리", 금융: "돈 관리", 운동: "건강",
  환경: "환경·안전", 안전: "환경·안전", 생활: "생활 편의", 생활편의: "생활 편의",
  계산: "계산·도구", 도구: "계산·도구", 기타: "계산·도구",
};
// 제목 > 설명 > 본문 순서로 보고, 먼저 걸리는 낱말의 분류를 쓴다. 위에 있는 줄이 우선.
const CATEGORY_KEYWORDS = [
  ["환경·안전", /분리수거|재활용|탄소|에너지|전기\s*절약|환경|기후|쓰레기|플라스틱|안전|재난|지진|화재|응급|미세먼지|대피/],
  ["돈 관리", /용돈|가계부|환율|저축|할인|가격|정산|더치|n빵|엔빵|세금|이자|예산|지출|소비|쇼핑|money|budget/i],
  ["건강", /운동|건강|물\s*마시|수분|수면|잠|칼로리|bmi|걸음|만보|스트레칭|식단|다이어트|체중|키\s*성장|심박|명상|호흡/i],
  ["시간·일정", /타이머|스톱워치|시계|알람|일정|시간표|플래너|할\s*일|투두|todo|to-do|뽀모도로|pomodoro|디데이|d-day|달력|캘린더|calendar|습관|루틴|체크리스트/i],
  ["학습", /단어|영어|수학|공부|시험|암기|퀴즈|quiz|구구단|플래시\s*카드|flashcard|맞춤법|한자|과학|역사|사회|문제\s*풀|오답|학습|받아쓰기|발음|번역/i],
  ["생활 편의", /날씨|레시피|요리|메뉴|급식|추천|뽑기|룰렛|자리\s*배치|모둠|짝|청소\s*당번|당번|분실물|메모|일기|투표|설문|길\s*찾기|버스|지도/],
  ["계산·도구", /계산기|계산|변환|단위|환산|랜덤|난수|비밀번호|qr|글자\s*수|카운터|측정|calculator|converter/i],
];

function htmlToText(html) {
  return decodeEntities(
    html
      .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<[^>]+>/g, " ")
  ).replace(/\s+/g, " ").trim();
}
function metaContent(html, name) {
  const re = new RegExp(`<meta\\b[^>]*\\bname\\s*=\\s*["']${name}["'][^>]*>`, "i");
  const tag = re.exec(html)?.[0];
  if (!tag) return "";
  return decodeEntities(/\bcontent\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1] ?? "").replace(/\s+/g, " ").trim();
}
function normalizeCategory(raw) {
  const k = String(raw ?? "").replace(/\s+/g, "");
  if (!k) return "";
  const hit = CATEGORIES.find((c) => c.replace(/\s+/g, "") === k);
  return hit ?? CATEGORY_ALIASES[k] ?? "";
}
function guessCategory(title, desc, body) {
  for (const part of [title, desc, body.slice(0, 1500)]) {
    if (!part) continue;
    for (const [cat, re] of CATEGORY_KEYWORDS) if (re.test(part)) return cat;
  }
  return DEFAULT_CATEGORY;
}
// 카드에 보일 한 줄 설명: <meta name="description"> → 첫 <p>/<h2> 중 알맞은 길이의 글
function guessDescription(html, title) {
  const clip = (s) => ([...s].length > 70 ? [...s].slice(0, 69).join("") + "…" : s);
  const meta = metaContent(html, "description");
  if (meta) return clip(meta);
  const body = html.replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, " ");
  const re = /<(p|h2|h3)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m;
  for (let i = 0; (m = re.exec(body)) && i < 6; i++) {
    const t = htmlToText(m[2]);
    const len = [...t].length;
    if (len >= 8 && len <= 90 && /[가-힣]/.test(t) && normTitle(t) !== normTitle(title)) return clip(t);
  }
  return "";
}

// ---------- 저장 공간 나누기 ----------
// 모든 프로그램이 같은 실행 주소(-play)에서 열리므로, 그냥 두면 '할 일 목록' 두 개가 같은 저장 칸(localStorage)을
// 함께 써서 서로 덮어쓴다. 파일 맨 앞에 작은 코드를 넣어 저장 칸 이름 앞에 프로그램 ID 를 붙인다.
const STORAGE_MARK = "data-gallery-storage";
function storageShim(id) {
  return `<script ${STORAGE_MARK}="${id}">(function(){try{var P="app:${id}:",S=window.localStorage,T=Storage.prototype,g=T.getItem,s=T.setItem,r=T.removeItem,k=T.key,c=T.clear,L=Object.getOwnPropertyDescriptor(T,"length");function mine(){var a=[];for(var i=0;i<L.get.call(S);i++){var n=k.call(S,i);if(n&&n.indexOf(P)===0)a.push(n)}return a}T.getItem=function(n){return this===S?g.call(S,P+n):g.call(this,n)};T.setItem=function(n,v){return this===S?s.call(S,P+n,v):s.call(this,n,v)};T.removeItem=function(n){return this===S?r.call(S,P+n):r.call(this,n)};T.key=function(i){if(this!==S)return k.call(this,i);var n=mine()[i];return n==null?null:n.slice(P.length)};T.clear=function(){if(this!==S)return c.call(this);mine().forEach(function(n){r.call(S,n)})};Object.defineProperty(T,"length",{configurable:true,get:function(){return this===S?mine().length:L.get.call(this)}})}catch(e){}})();</script>`;
}
function withStorageShim(buf, id) {
  const html = buf.toString("utf8");
  const shim = storageShim(id);
  // <head> 바로 뒤 → 없으면 <html ...> 뒤 → 없으면 맨 앞 (단, <!DOCTYPE> 은 맨 앞에 남긴다)
  let out;
  if (/<head\b[^>]*>/i.test(html)) out = html.replace(/<head\b[^>]*>/i, (m) => m + shim);
  else if (/<html\b[^>]*>/i.test(html)) out = html.replace(/<html\b[^>]*>/i, (m) => m + shim);
  else if (/^\s*<!doctype[^>]*>/i.test(html)) out = html.replace(/^\s*<!doctype[^>]*>/i, (m) => m + shim);
  else out = shim + html;
  return Buffer.from(out, "utf8");
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return fallback;
    throw new Error(`${path.relative(ROOT, file)} 을(를) 읽을 수 없습니다: ${e.message}`);
  }
}

function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

// 목록의 "수정 시각" 글자를 분 단위 숫자로. 오늘 수정한 파일만 시각(16:04, 4:04 pm, 오후 4:04)으로 나오고
// 그 전 파일은 날짜로 나오므로, 읽지 못하면 -1(더 오래된 것으로 취급).
function parseClock(text) {
  const m = /(\d{1,2}):(\d{2})/.exec(text ?? "");
  if (!m) return -1;
  let h = Number(m[1]);
  if (/pm|오후/i.test(text) && h < 12) h += 12;
  if (/am|오전/i.test(text) && h === 12) h = 0;
  return h * 60 + Number(m[2]);
}

// 두 프로그램 파일이 "같은 프로그램의 다른 버전"인지 판단하기 위한 줄 단위 유사도 (0~1)
const lineCache = new WeakMap();
function linesOf(buf) {
  if (!lineCache.has(buf)) {
    lineCache.set(buf, new Set(buf.toString("utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length >= 12)));
  }
  return lineCache.get(buf);
}
function similarity(bufA, bufB) {
  const a = linesOf(bufA), b = linesOf(bufB);
  if (a.size === 0 || b.size === 0) return 0;
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n / (a.size + b.size - n);
}
const normTitle = (t) => String(t).replace(/\s+/g, "").toLowerCase();
// 서로 다른 프로그램끼리는 실측 최대 0.13. 제목까지 같으면 0.15, 제목이 달라도 0.4 이상이면 같은 프로그램의 수정본으로 본다.
function sameGameScore(a, b) {
  if (!a.buf || !b.buf) return 0;
  const s = similarity(a.buf, b.buf);
  if (s >= 0.4) return s;
  if (s >= 0.15 && normTitle(a.title) === normTitle(b.title)) return s;
  return 0;
}
const copyNo = (name) => Number(/\((\d+)\)/.exec(name)?.[1] ?? 0);

// ---------- 1단계: 목록 ----------
async function listFolder(folderId) {
  const res = await fetch(`https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folderId)}`, { headers: HEADERS });
  if (!res.ok) throw new Error(`폴더 목록 응답 ${res.status}`);
  const html = await res.text();
  const entries = [];
  const re = /id="entry-([\w-]+)"[\s\S]*?class="flip-entry-title">([^<]*)<(?:(?!id="entry-)[\s\S])*?flip-entry-last-modified"><div>([^<]*)</g;
  let m;
  while ((m = re.exec(html))) entries.push({ driveId: m[1], sourceName: decodeEntities(m[2]).trim(), mtime: parseClock(m[3]) });
  if (entries.length === 0) throw new Error("폴더에서 항목을 하나도 찾지 못함 (공유 설정 또는 화면 구조 변경 가능성)");
  return entries.filter((e) => /\.html$/i.test(e.sourceName));
}

// ---------- 2단계: 내려받기 ----------
async function download(driveId) {
  let res = await fetch(`https://drive.google.com/uc?export=download&id=${encodeURIComponent(driveId)}`, { headers: HEADERS });
  let buf = res.ok ? Buffer.from(await res.arrayBuffer()) : null;
  const head = buf ? buf.subarray(0, 4000).toString("utf8") : "";
  if (!buf || head.includes("Google Drive - Virus scan warning")) {
    const uuid = /name="uuid" value="([^"]+)"/.exec(buf ? buf.toString("utf8") : "")?.[1] ?? "";
    res = await fetch(
      `https://drive.usercontent.google.com/download?id=${encodeURIComponent(driveId)}&export=download&confirm=t&uuid=${encodeURIComponent(uuid)}`,
      { headers: HEADERS }
    );
    if (!res.ok) throw new Error(`내려받기 응답 ${res.status}`);
    buf = Buffer.from(await res.arrayBuffer());
    if (buf.subarray(0, 4000).toString("utf8").includes("Google Drive - Virus scan warning")) throw new Error("바이러스 검사 안내를 통과하지 못함");
  }
  return buf;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    })
  );
  return out;
}

// ---------- 3단계: 해석 ----------
// 파일 이름 해석.
// 구글 설문은 올린 파일 이름 뒤에 " - 계정이름"을 붙인다. 학교 계정 이름이 실명이 아닌 경우(예: "ID 3101")가 많으므로
// 1) 학생이 파일 이름에 직접 쓴 학번·이름(예: "21214홍길동", "21214 홍길동", "홍길동21214")을 먼저 쓰고
// 2) 없으면 계정 이름이 실명일 때 그 이름을 쓰고
// 3) 그것도 없으면 학번(4~5자리)만으로 인식한다. 계정 표시 이름("ID 61" 등)은 화면에 내보내지 않는다.
const fileBase = (sourceName) =>
  sourceName.replace(/\.html$/i, "").replace(/\s+-\s+[^-]*$/, "").replace(/\s*\(\d+\)\s*/g, " ").trim();
function readFileName(sourceName) {
  const base = fileBase(sourceName);
  let m = /(?:^|\D)(\d{4,5})\s*[-_.]?\s*([가-힣]{2,5})\s*$/.exec(base); // ...21214홍길동
  if (m) return { studentNo: m[1], name: m[2] };
  m = /^\s*([가-힣]{2,5})\s*[-_.]?\s*(\d{4,5})\s*$/.exec(base); // 홍길동21214
  if (m) return { studentNo: m[2], name: m[1] };
  m = NAME_RE.exec(sourceName); // 계정 이름이 실명인 경우: "21214 - 홍길동.html"
  if (m) return { studentNo: m[1], name: m[2].replace(/\s+/g, "") };
  const all = [...base.matchAll(/(?:^|\D)(\d{4,5})(?!\d)/g)];
  return { studentNo: all.length ? all[all.length - 1][1] : "", name: "" };
}

function analyze(sourceName, buf) {
  const { studentNo, name } = readFileName(sourceName);
  if (!studentNo) return { skip: "파일명에서 학번을 찾지 못함" };

  const text = buf.toString("utf8");
  const head = text.slice(0, 2000);
  const lower = text.toLowerCase();
  const rawTitle = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text)?.[1] ?? "";
  let title = decodeEntities(rawTitle).replace(/\s+/g, " ").trim();

  if (buf.length === 0 || !["<html", "<!doctype", "<script", "<canvas", "<body"].some((t) => lower.includes(t))) {
    return { skip: "HTML 파일이 아님", studentNo, name };
  }
  if (head.includes("saved from url=") && AI_CHAT_HOSTS.some((h) => head.includes(h))) return { skip: REASON_AI, studentNo, name };
  if (title.endsWith(" - Google Gemini")) return { skip: REASON_AI, studentNo, name };

  if (!title) {
    title = fileBase(sourceName) // 계정 이름을 뗀 파일 이름에서 학번·이름을 빼고 남은 글자
      .replace(new RegExp(`(^|\\D)${studentNo}(?!\\d)`), "$1")
      .replace(name ? new RegExp(name, "g") : /$^/, "")
      .replace(/code_artifact|index/gi, "")
      .replace(/\(\d+\)/g, "")
      .replace(/^[\s\-_]+|[\s\-_]+$/g, "")
      .replace(/\s+/g, " ");
  }
  if (!title) title = `${name || studentNo}의 프로그램`;
  if ([...title].length > 60) title = [...title].slice(0, 59).join("") + "…";

  const description = guessDescription(text, title);
  const category = normalizeCategory(metaContent(text, "category")) || guessCategory(title, description, htmlToText(text));

  return {
    studentNo,
    name,
    title,
    description,
    category,
    hash: createHash("sha256").update(buf).digest("hex").slice(0, 16),
    size: buf.length,
  };
}

// ---------- 본문 ----------
async function main() {
  const config = await readJson(path.join(ROOT, "sync.config.json"), { folderIds: [] });
  config.folderIds = (config.folderIds ?? []).filter((id) => /^[\w-]{10,}$/.test(id));
  if (!config.folderIds.length) console.log("sync.config.json 에 제출 폴더 ID 가 아직 없습니다 (매뉴얼 6단계). 빈 목록으로 진행합니다.");
  const overrides = await readJson(path.join(ROOT, "overrides.json"), {});
  const prevData = await readJson(GAMES_JSON, { games: [] });
  const prevReport = await readJson(REPORT_JSON, { skipped: [] });
  const prev = Array.isArray(prevData.games) ? prevData.games : [];
  const prevByDrive = new Map(prev.map((g) => [g.driveId, g]));
  const now = new Date().toISOString();

  // 1. 목록 (실패하면 아무것도 건드리지 않고 종료)
  let sources = [];
  try {
    for (const folderId of config.folderIds ?? []) sources.push(...(await listFolder(folderId)));
  } catch (e) {
    console.error(`목록을 읽지 못했습니다: ${e.message}`);
    console.error("아무것도 바꾸지 않고 종료합니다.");
    process.exit(1);
  }
  const seen = new Set();
  sources = sources.filter((s) => !seen.has(s.driveId) && seen.add(s.driveId));

  let inboxNames = [];
  try {
    inboxNames = (await readdir(INBOX_DIR)).filter((n) => /\.html$/i.test(n));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  for (const n of inboxNames) sources.push({ driveId: `local:${n}`, sourceName: n, localPath: path.join(INBOX_DIR, n) });

  // 2~3. 내려받기 + 해석
  const skipped = [];
  const kept = []; // 내려받기 실패했지만 이전 결과를 유지하는 항목
  const cur = [];
  await mapLimit(sources, 4, async (s) => {
    let buf;
    try {
      buf = s.localPath ? await readFile(s.localPath) : await download(s.driveId);
    } catch (e) {
      const old = prevByDrive.get(s.driveId);
      if (old) kept.push(old);
      else skipped.push({ sourceName: s.sourceName, driveId: s.driveId, reason: "내려받기 실패" });
      console.error(`! 내려받기 실패: ${s.sourceName} (${e.message})`);
      return;
    }
    const a = analyze(s.sourceName, buf);
    if (a.skip) skipped.push({ sourceName: s.sourceName, driveId: s.driveId, reason: a.skip, studentNo: a.studentNo, name: a.name });
    else cur.push({ ...s, ...a, buf });
  });
  cur.sort((a, b) => (a.sourceName < b.sourceName ? -1 : a.sourceName > b.sourceName ? 1 : 0));

  // 4. ID 배정
  const presentDriveIds = new Set(sources.map((s) => s.driveId));
  const usedIds = new Set(kept.map((g) => g.id));
  const inherited = new Set();
  const results = [];

  const finish = (c, id, addedAt, old) => {
    usedIds.add(id);
    results.push({
      id,
      studentNo: c.studentNo,
      name: c.name,
      title: c.title,
      description: c.description,
      category: c.category,
      file: `${id}.html`,
      driveId: c.driveId,
      sourceName: c.sourceName,
      hash: c.hash,
      size: c.size,
      addedAt,
      updatedAt: old && old.hash === c.hash ? old.updatedAt : now,
      buf: c.buf,
      isNew: !old,
      isChanged: Boolean(old) && old.hash !== c.hash,
      // 이 프로그램의 옛 버전 파일들(폴더에 아직 남아 있는 것만 기억)
      replaced: (old?.replaced ?? []).filter((d) => d !== c.driveId && presentDriveIds.has(d)),
    });
  };

  const fresh = [];
  for (const c of cur) {
    const old = prevByDrive.get(c.driveId);
    if (old && ID_RE.test(old.id)) finish(c, old.id, old.addedAt, old);
    else fresh.push(c);
  }
  // 이미 새 버전으로 교체된 옛 파일 (그 프로그램의 현재 파일이 폴더에 있는 동안만 유효)
  const retired = new Set(results.flatMap((r) => r.replaced));
  // 오래된 파일부터 처리해서, 같은 프로그램이면 나중 파일이 앞 파일을 대체하게 한다
  // (최신 파일이 폴더에서 지워져 옛 버전들이 되살아나는 경우에는, 기억해 둔 교체 순서를 그대로 따른다)
  const pastOrder = new Map();
  for (const g of prev) (g.replaced ?? []).forEach((d, i) => pastOrder.set(d, i));
  const rank = (c) => (pastOrder.has(c.driveId) ? pastOrder.get(c.driveId) : Infinity);
  fresh.sort(
    (a, b) =>
      (rank(a) === rank(b) ? 0 : rank(a) < rank(b) ? -1 : 1) ||
      (a.mtime ?? -1) - (b.mtime ?? -1) ||
      copyNo(a.sourceName) - copyNo(b.sourceName) ||
      (a.sourceName < b.sourceName ? -1 : 1)
  );
  for (const c of fresh) {
    if (retired.has(c.driveId)) {
      skipped.push({ sourceName: c.sourceName, driveId: c.driveId, reason: REASON_OLD, studentNo: c.studentNo, name: c.name });
      continue;
    }
    // 같은 학생의 같은 프로그램을 고쳐서 또 올린 경우: 새 파일만 보이고, ID(=좋아요)는 그대로 이어받는다
    if (!results.some((r) => r.studentNo === c.studentNo && r.hash === c.hash)) {
      const match = results
        .filter((r) => r.studentNo === c.studentNo)
        .map((r) => ({ r, score: sameGameScore(r, c) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)[0]?.r;
      if (match) {
        skipped.push({ sourceName: match.sourceName, driveId: match.driveId, reason: REASON_OLD, studentNo: match.studentNo, name: match.name });
        match.replaced = [...match.replaced.filter((d) => d !== c.driveId), match.driveId];
        retired.add(match.driveId);
        Object.assign(match, { driveId: c.driveId, sourceName: c.sourceName, title: c.title, description: c.description, category: c.category, hash: c.hash, size: c.size, buf: c.buf, updatedAt: now, isChanged: !match.isNew });
        continue;
      }
    }
    // 같은 학생이 똑같은 파일을 두 번 올린 경우: 한 번만 게시 (서로 다른 프로그램은 몇 개든 허용)
    if (results.some((r) => r.studentNo === c.studentNo && r.hash === c.hash)) {
      skipped.push({ sourceName: c.sourceName, driveId: c.driveId, reason: REASON_DUP, studentNo: c.studentNo, name: c.name });
      continue;
    }
    const candidates = prev
      .filter((g) => g.studentNo === c.studentNo && !presentDriveIds.has(g.driveId) && !inherited.has(g.id) && !usedIds.has(g.id) && ID_RE.test(g.id))
      .sort((a, b) => a.id.length - b.id.length || (a.id < b.id ? -1 : 1));
    if (candidates.length) {
      const old = candidates[0];
      inherited.add(old.id);
      finish(c, old.id, old.addedAt, old); // 다시 제출: 좋아요 유지
      continue;
    }
    let id = c.studentNo;
    for (let n = 2; usedIds.has(id); n++) id = `${c.studentNo}-${n}`;
    finish(c, id, now, null);
  }

  // overrides
  const games = [];
  for (const g of results) {
    const o = overrides[g.id];
    if (o && typeof o.title === "string" && o.title.trim()) g.title = o.title.trim();
    if (o && typeof o.description === "string") g.description = o.description.trim();
    if (o && normalizeCategory(o.category)) g.category = normalizeCategory(o.category);
    if (o && o.hide === true) skipped.push({ sourceName: g.sourceName, driveId: g.driveId, reason: "교사가 숨김" });
    else games.push(g);
  }
  for (const g of kept) {
    if (overrides[g.id]?.hide === true) skipped.push({ sourceName: g.sourceName, driveId: g.driveId, reason: "교사가 숨김" });
    else games.push({ ...g, buf: null });
  }

  games.sort((a, b) => a.studentNo.localeCompare(b.studentNo) || a.id.localeCompare(b.id));
  skipped.sort((a, b) => a.sourceName.localeCompare(b.sourceName));

  // 5. 쓰기
  await mkdir(PLAY_DIR, { recursive: true });
  await mkdir(path.dirname(GAMES_JSON), { recursive: true });
  const keepFiles = new Set(["index.html"]);
  for (const g of games) {
    if (!ID_RE.test(g.id)) throw new Error(`잘못된 프로그램 ID: ${g.id}`);
    keepFiles.add(g.file);
    if (!g.buf) continue;
    const target = path.join(PLAY_DIR, g.file);
    const out = withStorageShim(g.buf, g.id);
    let same = false;
    try {
      same = (await readFile(target)).equals(out);
    } catch {}
    if (!same) await writeFile(target, out);
  }
  const removed = [];
  for (const f of await readdir(PLAY_DIR)) {
    if (/\.html$/i.test(f) && !keepFiles.has(f)) {
      await unlink(path.join(PLAY_DIR, f));
      removed.push(f);
    }
  }

  const clean = games.map(({ buf, isNew, isChanged, replaced, ...g }) => (replaced?.length ? { ...g, replaced } : g));
  // 갤러리에 보여 줄 "다시 제출이 필요해요" 목록 (교사가 숨긴 프로그램은 제외)
  const rejected = skipped
    .filter((s) => ![ "교사가 숨김", REASON_DUP, REASON_OLD ].includes(s.reason))
    .map((s) => ({
      // 계정 이름(구글 설문이 붙인 " - 이름")은 빼고 보여 준다
      who: s.studentNo ? `${s.studentNo} ${s.name ?? ""}`.trim() : s.sourceName.replace(/\s+-\s+[^-]*(\.html)$/i, "$1"),
      reason: s.reason,
      fix: FIXES[s.reason] ?? "선생님께 문의해 주세요.",
    }));
  if (!prevData.updatedAt || JSON.stringify(clean) !== JSON.stringify(prev) || JSON.stringify(rejected) !== JSON.stringify(prevData.rejected ?? [])) {
    await writeFile(GAMES_JSON, JSON.stringify({ updatedAt: now, games: clean, rejected }, null, 2) + "\n");
  }
  if (JSON.stringify(skipped) !== JSON.stringify(prevReport.skipped ?? [])) {
    await writeFile(REPORT_JSON, JSON.stringify({ updatedAt: now, skipped }, null, 2) + "\n");
  }

  // 6. 보고
  const added = games.filter((g) => g.isNew);
  const changed = games.filter((g) => g.isChanged);
  const lines = [`프로그램 ${games.length}개 (새로 추가 ${added.length}, 내용 변경 ${changed.length}, 삭제 ${removed.length})`];
  for (const g of added) lines.push(`+ ${g.id} ${g.name} — ${g.title}`);
  for (const g of changed) lines.push(`~ ${g.id} ${g.name} — ${g.title}`);
  for (const f of removed) lines.push(`- ${f}`);
  if (skipped.length) {
    lines.push(`건너뜀 ${skipped.length}개`);
    for (const s of skipped) lines.push(`! ${s.sourceName} — ${s.reason}`);
  }
  console.log(lines.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, "```\n" + lines.join("\n") + "\n```\n");
  }
}

main().catch((e) => {
  console.error(`동기화 실패: ${e.message}`);
  process.exit(1);
});
