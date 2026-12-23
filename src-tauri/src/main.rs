#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use futures_util::{SinkExt, StreamExt};
use reqwest::Method;
use tokio_tungstenite::{connect_async, tungstenite::Message};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fs, path::PathBuf, time::Duration};

#[derive(Serialize, Deserialize, Clone)]
struct Account { id: String, name: String, #[serde(default)] avatar: Option<String> }

fn text<E: ToString>(e: E) -> String { e.to_string() }
fn file() -> PathBuf { dirs::data_local_dir().unwrap().join("BotClient").join("accounts.json") }
// 토큰은 Windows 자격 증명 관리자에만 저장
fn secret(id: &str) -> Result<keyring::Entry, String> { keyring::Entry::new("BotClient", id).map_err(text) }
fn save(list: &[Account]) -> Result<(), String> {
    fs::create_dir_all(file().parent().unwrap()).map_err(text)?;
    fs::write(file(), serde_json::to_vec(list).map_err(text)?).map_err(text)
}

async fn call(token: &str, method: &str, path: &str, body: Option<Value>) -> Result<Value, String> {
    if !path.starts_with('/') { return Err("잘못된 경로".into()); }
    let method = Method::from_bytes(method.as_bytes()).map_err(text)?;
    for _ in 0..3 {
        let mut req = reqwest::Client::new()
            .request(method.clone(), format!("https://discord.com/api/v10{path}"))
            .header("Authorization", format!("Bot {token}"))
            .header("User-Agent", "DiscordBot (https://example.com, 1.0)");
        if let Some(b) = &body { req = req.json(b); }
        let res = req.send().await.map_err(text)?;
        let status = res.status();
        let data: Value = res.json().await.unwrap_or(Value::Null);
        if status.as_u16() == 429 {
            let wait = data["retry_after"].as_f64().unwrap_or(1.0).clamp(0.0, 60.0);
            tokio::time::sleep(Duration::from_secs_f64(wait)).await;
            continue;
        }
        if status.is_success() { return Ok(data); }
        return Err(format!("{status}: {}", data["message"].as_str().unwrap_or("요청 실패")));
    }
    Err("요청 제한: 잠시 후 다시 시도하세요".into())
}

#[tauri::command]
fn accounts() -> Vec<Account> {
    fs::read(file()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

#[tauri::command]
async fn add(token: String) -> Result<(), String> {
    let token = token.trim();
    let me = call(token, "GET", "/users/@me", None).await?;
    let id = me["id"].as_str().ok_or("응답 오류")?.to_string();
    let name = me["username"].as_str().unwrap_or("bot").to_string();
    secret(&id)?.set_password(token).map_err(text)?;
    let mut list = accounts();
    list.retain(|a| a.id != id);
    list.push(Account { id, name, avatar: me["avatar"].as_str().map(String::from) });
    save(&list)
}

#[tauri::command]
fn forget(id: String) -> Result<(), String> {
    let _ = secret(&id)?.delete_credential();
    let mut list = accounts();
    list.retain(|a| a.id != id);
    save(&list)
}

#[tauri::command]
async fn api(account: String, method: String, path: String, body: Option<Value>) -> Result<Value, String> {
    let token = secret(&account)?.get_password().map_err(text)?;
    call(&token, &method, &path, body).await
}

#[derive(Default)]
struct Gateway(std::sync::Mutex<Option<tauri::async_runtime::JoinHandle<()>>>);

// 한 번의 Gateway 연결. 서버가 준 종료 코드를 돌려준다
async fn session(token: &str, presence: &Value) -> Option<u16> {
    let (ws, _) = connect_async("wss://gateway.discord.gg/?v=10&encoding=json").await.ok()?;
    let (mut tx, mut rx) = ws.split();
    let hello: Value = serde_json::from_str(rx.next().await?.ok()?.to_text().ok()?).ok()?;
    let ms = hello["d"]["heartbeat_interval"].as_u64()?;
    let identify = json!({"op": 2, "d": {"token": token, "intents": 0, "presence": presence,
        "properties": {"os": "windows", "browser": "botclient", "device": "botclient"}}});
    tx.send(Message::Text(identify.to_string().into())).await.ok()?;
    let mut tick = tokio::time::interval(Duration::from_millis(ms));
    let mut seq = Value::Null;
    loop {
        tokio::select! {
            _ = tick.tick() => tx.send(Message::Text(json!({"op": 1, "d": seq}).to_string().into())).await.ok()?,
            msg = rx.next() => match msg?.ok()? {
                Message::Text(t) => {
                    let v: Value = serde_json::from_str(&t).ok()?;
                    if !v["s"].is_null() { seq = v["s"].clone(); }
                    if v["op"] == 7 || v["op"] == 9 { return None; }
                }
                Message::Close(f) => return f.map(|f| u16::from(f.code)),
                _ => {}
            }
        }
    }
}

// presence가 없으면 연결을 끊는다(오프라인)
#[tauri::command]
fn presence(state: tauri::State<'_, Gateway>, account: String, presence: Option<Value>) -> Result<(), String> {
    let mut task = state.0.lock().map_err(text)?;
    if let Some(t) = task.take() { t.abort(); }
    let Some(p) = presence else { return Ok(()); };
    let token = secret(&account)?.get_password().map_err(text)?;
    *task = Some(tauri::async_runtime::spawn(async move {
        loop {
            if matches!(session(&token, &p).await, Some(4004 | 4010..=4014)) { break; }
            tokio::time::sleep(Duration::from_secs(10)).await;
        }
    }));
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .manage(Gateway::default())
        .invoke_handler(tauri::generate_handler![accounts, add, forget, api, presence])
        .run(tauri::generate_context!())
        .expect("실행 실패");
}
