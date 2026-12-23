import { useEffect, useState, type MouseEvent } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import "./style.css";

type Item = { id: string; name: string; type?: number; position?: number; parent_id?: string | null };
type Msg = { id: string; content: string; timestamp: string; embeds: unknown[]; author: { id: string; username: string; avatar: string | null } };
type Bot = Item & { avatar: string | null };
type Presence = { status: string; type: number; text: string; url: string };
const offline: Presence = { status: "offline", type: 4, text: "", url: "" };
const names: Record<string, string> = { online: "온라인", idle: "자리 비움", dnd: "다른 용무 중", offline: "오프라인" };
type Action = { label: string; run: () => Promise<unknown> };

function Avatar({ id, hash, name, kind = "avatars" }: { id: string; hash?: string | null; name: string; kind?: string }) {
  return hash ? <img className="av" src={`https://cdn.discordapp.com/${kind}/${id}/${hash}.png?size=64`} alt={name} /> : <span className="av">{name.slice(0, 1)}</span>;
}

function App() {
  const [bots, setBots] = useState<Bot[]>([]);
  const [bot, setBot] = useState(localStorage.getItem("bot") ?? "");
  const [modal, setModal] = useState<"" | "add" | "status" | "channel">("");
  const [accountsOpen, setAccountsOpen] = useState(false);
  const [pres, setPres] = useState<Presence>(offline);
  const [token, setToken] = useState("");
  const [guilds, setGuilds] = useState<Item[]>([]);
  const [guild, setGuild] = useState("");
  const [channels, setChannels] = useState<Item[]>([]);
  const [channel, setChannel] = useState("");
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number; items: Action[] }>();
  const [ask, setAsk] = useState<Action>();

  const [form, setForm] = useState({ id: "", name: "", type: 0, parent: "" });
  const reset = () => setForm({ id: "", name: "", type: 0, parent: "" });
  const api = <T,>(method: string, path: string, body?: object) => invoke<T>("api", { account: bot, method, path, body });
  const safe = (p: Promise<unknown>) => { setError(""); p.catch(e => setError(String(e))); };
  const loadBots = () => invoke<Bot[]>("accounts").then(list => {
    setBots(list);
    setBot(cur => list.some(b => b.id === cur) ? cur : list[0]?.id ?? "");
    if (!list.length) setModal("add");
  });
  const me = bots.find(b => b.id === bot);
  const apply = (p: Presence) => invoke("presence", { account: bot, presence: p.status === "offline" ? null : {
    status: p.status, since: null, afk: false,
    activities: p.text ? [{ name: p.type === 4 ? "Custom Status" : p.text, type: p.type, state: p.type === 4 ? p.text : undefined, url: p.type === 1 ? p.url : undefined }] : [],
  } });
  const loadChannels = () => api<Item[]>("GET", `/guilds/${guild}/channels`).then(c => setChannels(c.sort((a, b) => a.position! - b.position!)));
  const loadMsgs = () => api<Msg[]>("GET", `/channels/${channel}/messages?limit=50`).then(m => setMsgs(m.reverse()));

  useEffect(() => { safe(loadBots()); }, []);
  useEffect(() => {
    setGuilds([]); setGuild(""); setChannels([]); setChannel("");
    if (!bot) return;
    localStorage.setItem("bot", bot);
    const saved: Presence = JSON.parse(localStorage.getItem("presence:" + bot) ?? "null") ?? offline;
    setPres(saved);
    safe(apply(saved));
    safe(api<Item[]>("GET", "/users/@me/guilds").then(setGuilds));
  }, [bot]);
  useEffect(() => {
    setChannels([]); setChannel("");
    reset();
    if (guild) safe(loadChannels());
  }, [guild]);
  useEffect(() => {
    setMsgs([]);
    if (!channel) return;
    let alive = true;
    const poll = () => api<Msg[]>("GET", `/channels/${channel}/messages?limit=50`)
      .then(m => { if (alive) setMsgs(m.reverse()); }).catch(e => { if (alive) setError(String(e)); });
    poll();
    const timer = setInterval(poll, 5000);
    return () => { alive = false; clearInterval(timer); };
  }, [channel]);

  function send() {
    if (!draft.trim() || !channel) return;
    const run = () => api("POST", `/channels/${channel}/messages`, { content: draft }).then(() => { setDraft(""); return loadMsgs(); });
    if (/@(everyone|here)|<@&\d+>/.test(draft)) setAsk({ label: "전체/역할 알림이 갈 수 있습니다. 전송", run });
    else safe(run());
  }

  function open(e: MouseEvent, m: Msg) {
    e.preventDefault();
    const member = `/guilds/${guild}/members/${m.author.id}`;
    const timeout = (until: string | null) => api("PATCH", member, { communication_disabled_until: until });
    const confirm = (label: string, run: () => Promise<unknown>) => ({ label, run: async () => setAsk({ label: `${m.author.username}: ${label}`, run }) });
    setMenu({ x: e.clientX, y: e.clientY, items: [
      { label: "멘션", run: async () => setDraft(d => `${d}<@${m.author.id}> `) },
      confirm("메시지 삭제", () => api("DELETE", `/channels/${channel}/messages/${m.id}`).then(loadMsgs)),
      confirm("타임아웃 10분", () => timeout(new Date(Date.now() + 600000).toISOString())),
      { label: "타임아웃 해제", run: () => timeout(null) },
      confirm("차단(밴)", () => api("PUT", `/guilds/${guild}/bans/${m.author.id}`, {})),
      { label: "밴 해제", run: () => api("DELETE", `/guilds/${guild}/bans/${m.author.id}`) },
    ] });
  }

  function save() {
    if (!form.name.trim()) return;
    const parent_id = form.type === 4 ? undefined : form.parent || null;
    safe((form.id
      ? api("PATCH", `/channels/${form.id}`, { name: form.name, parent_id })
      : api("POST", `/guilds/${guild}/channels`, { name: form.name, type: form.type, parent_id })
    ).then(() => { reset(); setModal(""); return loadChannels(); }));
  }

  function openChannel(e: MouseEvent, c: Item) {
    e.preventDefault();
    const what = c.type === 4 ? "카테고리" : "채널";
    setMenu({ x: e.clientX, y: e.clientY, items: [
      { label: `${what} 수정`, run: async () => { setForm({ id: c.id, name: c.name, type: c.type!, parent: c.parent_id ?? "" }); setModal("channel"); } },
      { label: `${what} 삭제`, run: async () => setAsk({ label: `${c.name} ${what} 삭제(복구 불가)`, run: () =>
        api("DELETE", `/channels/${c.id}`).then(() => { if (c.id === channel) setChannel(""); reset(); return loadChannels(); }) }) },
    ] });
  }

  const categories = channels.filter(c => c.type === 4);
  const icons: Record<number, string> = { 0: "# ", 2: "🔊 ", 5: "📢 ", 13: "🎙 ", 15: "💬 " };
  const row = (c: Item) =>
    <button key={c.id} className={c.id === channel ? "on" : ""} onContextMenu={e => openChannel(e, c)}
      onClick={() => { if (c.type === 0 || c.type === 5) setChannel(c.id); }}>{icons[c.type!]}{c.name}</button>;

  const current = channels.find(c => c.id === channel);
  const close = () => { setModal(""); setToken(""); reset(); };

  return (
    <div className="app" onClick={() => { setMenu(undefined); setAccountsOpen(false); }}>
      <nav className="rail">{guilds.map(g => <button key={g.id} title={g.name} className={g.id === guild ? "on" : ""} onClick={() => setGuild(g.id)}>
        <Avatar id={g.id} hash={(g as Item & { icon?: string }).icon} name={g.name} kind="icons" /></button>)}</nav>
      <aside>
        <header>{guilds.find(g => g.id === guild)?.name ?? "서버를 선택하세요"}
          {guild && <button title="채널 만들기" onClick={() => { reset(); setModal("channel"); }}>＋</button>}</header>
        <div className="channels">
          {channels.filter(c => c.type !== 4 && !c.parent_id).map(row)}
          {categories.map(k => <div key={k.id}>
            <small onContextMenu={e => openChannel(e, k)}>{k.name}</small>
            {channels.filter(c => c.parent_id === k.id).map(row)}
          </div>)}
        </div>
        <div className="panel" title="우클릭: 계정 목록"
          onClick={e => { e.stopPropagation(); setAccountsOpen(o => !o); }}
          onContextMenu={e => { e.preventDefault(); e.stopPropagation(); setAccountsOpen(true); }}>
          {me ? <><Avatar id={me.id} hash={me.avatar} name={me.name} />
            <span><b>{me.name}</b><small>{pres.status !== "offline" && pres.text || names[pres.status]}</small></span>
            <i className={"dot " + pres.status} /></> : <span>계정 없음</span>}
        </div>
        {accountsOpen && <div className="accounts" onClick={e => e.stopPropagation()}>
          <small>계정 목록</small>
          {bots.map(b => <div key={b.id} className="account">
            <button onClick={() => { setBot(b.id); setAccountsOpen(false); }}><Avatar id={b.id} hash={b.avatar} name={b.name} />{b.name}{b.id === bot && " ✓"}</button>
            <button title="계정 삭제" onClick={() => setAsk({ label: `${b.name} 계정을 목록에서 삭제`, run: async () => {
              if (b.id === bot) await invoke("presence", { account: b.id, presence: null });
              await invoke("forget", { id: b.id }); await loadBots(); } })}>✕</button>
          </div>)}
          <button onClick={() => { setModal("add"); setAccountsOpen(false); }}>＋ 계정 추가하기</button>
          {me && <button onClick={() => { setModal("status"); setAccountsOpen(false); }}>상태 설정</button>}
        </div>}
      </aside>
      <main>
        <header>{current ? "# " + current.name : "채널을 선택하세요"}</header>
        {error && <p className="error" onClick={() => setError("")}>{error} ✕</p>}
        {ask && <p className="ask">{ask.label}할까요? <button onClick={() => { safe(ask.run()); setAsk(undefined); }}>확인</button> <button onClick={() => setAsk(undefined)}>취소</button></p>}
        <div className="msgs"><div>{msgs.map(m =>
          <article key={m.id} onContextMenu={e => open(e, m)}>
            <Avatar id={m.author.id} hash={m.author.avatar} name={m.author.username} />
            <div><b>{m.author.username}</b><time>{new Date(m.timestamp).toLocaleString("ko-KR")}</time>
              <p>{m.content || (m.embeds.length ? "[임베드]" : "[내용 없음]")}</p></div>
          </article>)}</div></div>
        {current && <form onSubmit={e => { e.preventDefault(); send(); }}>
          <input value={draft} maxLength={2000} placeholder={`#${current.name}에 메시지 보내기`} onChange={e => setDraft(e.target.value)} />
        </form>}
      </main>
      {menu && <div className="menu" style={{ left: menu.x, top: menu.y }}>{menu.items.map(a =>
        <button key={a.label} onClick={() => safe(a.run())}>{a.label}</button>)}</div>}
      {modal && <div className="overlay">
        <form className="modal" onSubmit={e => {
          e.preventDefault();
          if (modal === "add") safe(invoke("add", { token }).then(async () => {
            const list = await invoke<Bot[]>("accounts");
            setBots(list); setBot(list[list.length - 1].id); close();
          }));
          else if (modal === "status") safe(apply(pres).then(() => { localStorage.setItem("presence:" + bot, JSON.stringify(pres)); close(); }));
          else save();
        }}>
          {modal === "add" && <><h2>봇 계정 추가</h2><p>개발자 포털에서 복사한 봇 토큰을 입력하세요.</p>
            <input type="password" autoFocus placeholder="봇 토큰" value={token} onChange={e => setToken(e.target.value)} /></>}
          {modal === "status" && <><h2>상태 설정</h2>
            <select value={pres.status} onChange={e => setPres({ ...pres, status: e.target.value })}>
              {Object.entries(names).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            <select value={pres.type} onChange={e => setPres({ ...pres, type: Number(e.target.value) })}>
              <option value={4}>상태 메시지</option><option value={0}>하는 중</option><option value={2}>듣는 중</option><option value={3}>시청 중</option><option value={5}>참가 중</option><option value={1}>방송 중</option></select>
            <input placeholder="내용" maxLength={128} value={pres.text} onChange={e => setPres({ ...pres, text: e.target.value })} />
            {pres.type === 1 && <input placeholder="Twitch 또는 YouTube 주소" value={pres.url} onChange={e => setPres({ ...pres, url: e.target.value })} />}</>}
          {modal === "channel" && <><h2>{form.id ? "수정" : "만들기"}</h2>
            <input autoFocus placeholder="이름" maxLength={100} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
            {!form.id && <select value={form.type} onChange={e => setForm({ ...form, type: Number(e.target.value) })}>
              <option value={0}>텍스트 채널</option><option value={2}>음성 채널</option><option value={15}>포럼 채널</option><option value={4}>카테고리</option></select>}
            {form.type !== 4 && <select value={form.parent} onChange={e => setForm({ ...form, parent: e.target.value })}>
              <option value="">카테고리 없음</option>{categories.map(k => <option key={k.id} value={k.id}>{k.name}</option>)}</select>}</>}
          {error && <p className="error">{error}</p>}
          <div className="actions">{bots.length > 0 && <button type="button" onClick={close}>취소</button>}<button className="primary">확인</button></div>
        </form>
      </div>}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
