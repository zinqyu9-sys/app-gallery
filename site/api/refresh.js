// 방문할 때 자동 반영: 누가 갤러리를 열면 제출 폴더에 새 파일이 있는지 보고, 있으면 동기화를 시작한다.
// (GitHub 의 '10분마다' 예약 실행은 늦거나 건너뛰는 일이 많아서 보완용)
//  GET /api/refresh → { started, newFiles } | { upToDate } | { recent, running, newFiles } | { disabled } | { error }
// 갤러리 화면은 열려 있는 동안 1분마다 이 주소를 부른다. 토큰(GitHub)은 새 파일이 있을 때만 쓴다.
// 저장소 이름은 Vercel 이 알려 주는 값을, 제출 폴더 ID 는 저장소의 sync.config.json 을 쓴다 (고칠 것 없음).
// 필요한 Vercel 환경 변수: GITHUB_TOKEN (이 저장소의 Actions 읽기·쓰기 권한 토큰, 매뉴얼 7단계)
const WORKFLOW = "sync.yml";
const COOLDOWN_MS = 90 * 1000; // 방금 시작한 동기화의 결과가 사이트에 올라오기 전에 또 시작하지 않도록
const REPO = `${process.env.VERCEL_GIT_REPO_OWNER}/${process.env.VERCEL_GIT_REPO_SLUG}`;
const BRANCH = process.env.VERCEL_GIT_COMMIT_REF || "main";

function github(path, init = {}) {
  return fetch(`https://api.github.com/repos/${REPO}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init.headers || {}),
    },
  });
}
const raw = (file) => fetch(`https://raw.githubusercontent.com/${REPO}/${BRANCH}/${file}?t=${Date.now()}`, { cache: "no-store" });

async function folderHtmlIds() {
  const cfg = await raw("sync.config.json");
  if (!cfg.ok) throw new Error("sync.config.json 을 읽지 못함 (저장소가 공개인지 확인)");
  const ids = [];
  for (const folderId of (await cfg.json()).folderIds || []) {
    const res = await fetch(`https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folderId)}`, { headers: { "Accept-Language": "ko" } });
    if (!res.ok) throw new Error(`drive ${res.status}`);
    const html = await res.text();
    if (!/id="flip-contents"/.test(html)) throw new Error("제출 폴더를 읽지 못함 (폴더 공유 설정 확인)");
    const re = /id="entry-([\w-]+)"[\s\S]*?class="flip-entry-title">([^<]*)</g;
    let m;
    while ((m = re.exec(html))) if (/\.html\s*$/i.test(m[2])) ids.push(m[1]);
  }
  return ids;
}

async function knownIds(host) {
  const known = new Set();
  const add = (g) => { if (g?.driveId) known.add(g.driveId); (g?.replaced || []).forEach((d) => known.add(d)); };
  const site = await fetch(`https://${host}/games.json?t=${Date.now()}`, { cache: "no-store" });
  if (site.ok) {
    const d = await site.json();
    [...(d.games || []), ...(d.hidden || []), ...(d.rejected || [])].forEach(add);
  }
  const rep = await raw("sync-report.json");
  if (rep.ok) (await rep.json()).skipped?.forEach(add);
  return known;
}

export default async function handler(req, res) {
  // 같은 15초 안에 여러 명이 열면 Vercel 이 이 답을 나눠 준다 (드라이브·GitHub 를 덜 부른다)
  res.setHeader("Cache-Control", "public, max-age=0, s-maxage=15, stale-while-revalidate=5");
  if (!process.env.GITHUB_TOKEN) return res.status(200).json({ disabled: true });
  try {
    // 1) 새 파일이 있는지 먼저 본다 (토큰 안 씀)
    const [ids, known] = await Promise.all([folderHtmlIds(), knownIds(req.headers.host)]);
    const fresh = ids.filter((id) => !known.has(id));
    if (!fresh.length) return res.status(200).json({ upToDate: true });
    // 2) 새 파일이 있을 때만 GitHub 에 묻는다: 이미 돌고 있거나 방금 돌았으면 기다린다
    const runs = await github(`/actions/workflows/${WORKFLOW}/runs?per_page=1`);
    if (!runs.ok) return res.status(200).json({ error: `GitHub 토큰 확인 실패 (${runs.status})` });
    const last = (await runs.json()).workflow_runs?.[0];
    if (last && (last.status !== "completed" || Date.now() - Date.parse(last.created_at) < COOLDOWN_MS)) {
      return res.status(200).json({ recent: true, running: last.status !== "completed", newFiles: fresh.length });
    }
    // 3) 동기화 시작
    const r = await github(`/actions/workflows/${WORKFLOW}/dispatches`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ref: BRANCH }),
    });
    return res.status(200).json({ started: r.status === 204, newFiles: fresh.length });
  } catch (e) {
    return res.status(200).json({ error: String(e.message || e) });
  }
}
