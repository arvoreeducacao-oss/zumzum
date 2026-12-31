use crate::api::AveiaClient;
use crate::keys::{current_identity, decode, encode};
use crate::library::valid_id;
use crate::local_mcp;
use anyhow::{anyhow, bail, Context, Result};
use aveia_e2e::connector;
use aveia_e2e::wrap::PUBLIC_KEY_BYTES;
use aveia_e2e::{Identity, PublicIdentity};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

const CONNECTORS_PATH: &str = "/api/app/connectors";
const RELAY_PATH: &str = "/api/app/connectors/relay";
const RELAY_POLL_TIMEOUT: Duration = Duration::from_secs(40);
const NOT_TRUSTED: &str = "O app do ZumZum não reconhece este conector. Conecte de novo pelo Pólen.";
const NO_IDENTITY: &str = "Este computador ainda não tem a chave da sua conta.";
const NOT_A_TOOL: &str = "O app do ZumZum só responde a perguntas de leitura.";
const NO_ANSWER: &str = "O app do ZumZum não conseguiu responder agora. Tente de novo.";

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connector {
    pub id: String,
    pub client_name: String,
    pub signature: String,
    pub created_at: String,
    #[serde(default)]
    pub connected: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorRequest {
    pub id: String,
    pub client_name: String,
    #[serde(default)]
    pub host: String,
    pub browser_key: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub expires_at: String,
}

impl ConnectorRequest {
    pub fn browser_public(&self) -> Result<[u8; PUBLIC_KEY_BYTES]> {
        connector::public_key(&decode(&self.browser_key)?).map_err(|_| anyhow!("o pedido veio com uma chave inválida"))
    }

    pub fn ask_title(&self) -> String {
        format!("O {} quer ler o seu ZumZum", self.client_name.trim())
    }

    pub fn match_code(&self) -> Option<String> {
        self.browser_public().ok().map(|public| connector::match_code(&public))
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct ConnectorsView {
    pub connectors: Vec<Connector>,
    pub requests: Vec<ConnectorRequest>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayConnector {
    pub id: String,
    pub client_name: String,
    pub signature: String,
}

#[derive(Clone, PartialEq, Eq, Deserialize)]
pub struct RelayJob {
    pub id: String,
    pub connector: RelayConnector,
    pub message: String,
}

impl std::fmt::Debug for RelayJob {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("RelayJob").field("id", &self.id).field("connector", &self.connector.id).finish_non_exhaustive()
    }
}

#[derive(Deserialize)]
struct RelayEnvelope {
    job: RelayJob,
}

#[derive(Serialize)]
struct ApprovalBody {
    decision: &'static str,
    signature: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApprovedAnswer {
    connector_id: String,
}

fn checked(id: &str) -> Result<&str> {
    if valid_id(id) {
        Ok(id)
    } else {
        bail!("id inválido")
    }
}

impl AveiaClient {
    pub async fn connectors(&self) -> Result<ConnectorsView> {
        self.read(CONNECTORS_PATH, &[]).await
    }

    pub async fn deny_connector(&self, request_id: &str) -> Result<()> {
        let path = format!("{CONNECTORS_PATH}/requests/{}", checked(request_id)?);
        self.write(reqwest::Method::POST, &path, Some(&json!({ "decision": "deny" }))).await?;
        Ok(())
    }

    async fn approve_connector(&self, request_id: &str, signature: &[u8]) -> Result<String> {
        let path = format!("{CONNECTORS_PATH}/requests/{}", checked(request_id)?);
        let body = ApprovalBody { decision: "allow", signature: encode(signature) };
        let response = self.write(reqwest::Method::POST, &path, Some(&body)).await?;
        let answer: ApprovedAnswer = response.json().await.map_err(|_| anyhow!("resposta inesperada do servidor"))?;
        Ok(answer.connector_id)
    }

    pub async fn next_relay_job(&self) -> Result<Option<RelayJob>> {
        let response = self
            .http()
            .get(format!("{}{RELAY_PATH}", self.base()))
            .bearer_auth(self.token())
            .timeout(RELAY_POLL_TIMEOUT)
            .send()
            .await
            .context("não consegui falar com o servidor")?;
        let status = response.status();
        if status == reqwest::StatusCode::NO_CONTENT {
            return Ok(None);
        }
        if !status.is_success() {
            bail!("o servidor respondeu {status}");
        }
        let envelope: RelayEnvelope = response.json().await.map_err(|_| anyhow!("resposta inesperada do servidor"))?;
        Ok(Some(envelope.job))
    }

    pub async fn answer_relay_job(&self, job_id: &str, result: &Value) -> Result<()> {
        let path = format!("{RELAY_PATH}/{}", checked(job_id)?);
        self.write(reqwest::Method::POST, &path, Some(&json!({ "result": result }))).await?;
        Ok(())
    }
}

pub async fn approve(client: &AveiaClient, identity: &Identity, request: &ConnectorRequest) -> Result<String> {
    let signature = connector::approve(identity, &request.id, request.client_name.trim());
    client.approve_connector(&request.id, &signature).await
}

pub fn trusted(relay: &RelayConnector, owner: &PublicIdentity) -> bool {
    decode(&relay.signature).map(|signature| connector::verify(owner, &relay.id, &relay.client_name, &signature).is_ok()).unwrap_or(false)
}

pub fn is_tool_call(message: &str) -> bool {
    serde_json::from_str::<Value>(message).ok().and_then(|parsed| parsed.get("method").and_then(Value::as_str).map(|method| method == "tools/call")).unwrap_or(false)
}

pub fn error_result(message: &str) -> Value {
    json!({ "content": [{ "type": "text", "text": message }], "isError": true })
}

pub fn result_of(reply: Option<String>) -> Value {
    let Some(parsed) = reply.and_then(|text| serde_json::from_str::<Value>(&text).ok()) else { return error_result(NO_ANSWER) };
    if let Some(result) = parsed.get("result") {
        return result.clone();
    }
    error_result(parsed.pointer("/error/message").and_then(Value::as_str).unwrap_or(NO_ANSWER))
}

pub async fn relay_answer(client: &AveiaClient, identity: Option<&Identity>, job: &RelayJob) -> Value {
    let Some(identity) = identity else { return error_result(NO_IDENTITY) };
    if !trusted(&job.connector, &identity.public()) {
        return error_result(NOT_TRUSTED);
    }
    if !is_tool_call(&job.message) {
        return error_result(NOT_A_TOOL);
    }
    result_of(local_mcp::answer(client, &job.message).await)
}

pub async fn serve_relay_job(client: &AveiaClient, job: &RelayJob) -> Result<()> {
    let identity = current_identity().ok().flatten();
    let result = relay_answer(client, identity.as_ref(), job).await;
    client.answer_relay_job(&job.id, &result).await
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "9f1c2d3e-0000-4000-8000-000000000001";

    fn relay_of(identity: &Identity, client: &str, signed_as: &str) -> RelayConnector {
        RelayConnector { id: ID.to_string(), client_name: client.to_string(), signature: encode(&connector::approve(identity, ID, signed_as)) }
    }

    #[test]
    fn only_a_connector_approved_by_the_account_is_trusted() {
        let identity = Identity::generate();
        assert!(trusted(&relay_of(&identity, "Pólen", "Pólen"), &identity.public()));
        assert!(!trusted(&relay_of(&identity, "Outro", "Pólen"), &identity.public()));
        assert!(!trusted(&relay_of(&Identity::generate(), "Pólen", "Pólen"), &identity.public()));
        let broken = RelayConnector { signature: "curta".to_string(), ..relay_of(&identity, "Pólen", "Pólen") };
        assert!(!trusted(&broken, &identity.public()));
    }

    #[test]
    fn the_app_answers_only_tool_calls() {
        assert!(is_tool_call(r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_meeting"}}"#));
        assert!(!is_tool_call(r#"{"jsonrpc":"2.0","id":1,"method":"initialize"}"#));
        assert!(!is_tool_call("texto"));
    }

    #[test]
    fn the_reply_becomes_the_tool_result() {
        let result = json!({ "content": [{ "type": "text", "text": "{}" }] });
        assert_eq!(result_of(Some(json!({ "jsonrpc": "2.0", "id": 1, "result": result }).to_string())), result);
        assert_eq!(result_of(Some(r#"{"jsonrpc":"2.0","id":1,"error":{"code":-32603,"message":"falhou"}}"#.to_string())), error_result("falhou"));
        assert_eq!(result_of(None), error_result(NO_ANSWER));
    }

    #[tokio::test]
    async fn an_untrusted_job_never_reaches_the_server() {
        let identity = Identity::generate();
        let client = AveiaClient::new("http://127.0.0.1:9", "aveia_app_x").unwrap();
        let job = RelayJob { id: "j1".to_string(), connector: relay_of(&Identity::generate(), "Pólen", "Pólen"), message: r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_meeting","arguments":{}}}"#.to_string() };
        assert_eq!(relay_answer(&client, Some(&identity), &job).await, error_result(NOT_TRUSTED));
        assert_eq!(relay_answer(&client, None, &job).await, error_result(NO_IDENTITY));
        let trusted_job = RelayJob { connector: relay_of(&identity, "Pólen", "Pólen"), message: r#"{"jsonrpc":"2.0","id":1,"method":"initialize"}"#.to_string(), ..job };
        assert_eq!(relay_answer(&client, Some(&identity), &trusted_job).await, error_result(NOT_A_TOOL));
        assert!(!format!("{trusted_job:?}").contains("initialize"));
    }

    #[test]
    fn the_request_shows_the_same_code_as_the_browser() {
        let request = ConnectorRequest { id: "r1".to_string(), client_name: "Pólen".to_string(), host: "polen.northwind.example".to_string(), browser_key: encode(&[0u8; 32]), created_at: String::new(), expires_at: String::new() };
        assert_eq!(request.match_code().as_deref(), Some("198 958"));
        let broken = ConnectorRequest { browser_key: "curta".to_string(), ..request };
        assert!(broken.match_code().is_none());
    }

    #[test]
    fn the_server_lists_and_jobs_are_read() {
        let view: ConnectorsView = serde_json::from_str(r#"{"connectors":[{"id":"c1","clientName":"Pólen","signature":"b","createdAt":"2026-12-16T10:00:00.000Z","connected":true}],"requests":[{"id":"r1","clientName":"Pólen","host":"polen.northwind.example","browserKey":"x","createdAt":"t","expiresAt":"u"}]}"#).unwrap();
        assert!(view.connectors[0].connected);
        assert_eq!(view.requests[0].host, "polen.northwind.example");
        let envelope: RelayEnvelope = serde_json::from_str(r#"{"job":{"id":"j1","connector":{"id":"c1","clientName":"Pólen","signature":"s"},"message":"{}"}}"#).unwrap();
        assert_eq!(envelope.job.connector.client_name, "Pólen");
    }
}
