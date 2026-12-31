use crate::api::AveiaClient;
use crate::library::{valid_id, ApiError};
use anyhow::{bail, Result};
use serde::Deserialize;

const DEVICES_PATH: &str = "/api/app/keys/devices";
pub const DEVICE_UNLINKED: &str = "device-unlinked";

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedDevice {
    pub id: String,
    pub kind: String,
    pub label: String,
    pub created_at: String,
    #[serde(default)]
    pub last_used_at: Option<String>,
    pub current: bool,
}

impl LinkedDevice {
    pub fn is_browser(&self) -> bool {
        self.kind == "web"
    }
}

#[derive(Deserialize)]
struct DevicesAnswer {
    devices: Vec<LinkedDevice>,
}

pub fn unlinked(error: &anyhow::Error) -> bool {
    error.downcast_ref::<ApiError>().is_some_and(|found| found.status == 401 && found.code == DEVICE_UNLINKED)
}

impl AveiaClient {
    pub async fn linked_devices(&self) -> Result<Vec<LinkedDevice>> {
        Ok(self.read::<DevicesAnswer>(DEVICES_PATH, &[]).await?.devices)
    }

    pub async fn unlink_device(&self, id: &str) -> Result<()> {
        if !valid_id(id) {
            bail!("aparelho inválido");
        }
        self.write::<()>(reqwest::Method::DELETE, &format!("{DEVICES_PATH}/{id}"), None).await?;
        Ok(())
    }

    pub async fn name_this_device(&self, label: &str) -> Result<()> {
        self.write(reqwest::Method::PUT, &format!("{DEVICES_PATH}/current"), Some(&serde_json::json!({ "label": label }))).await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::upload::stub::serve;

    #[tokio::test]
    async fn lists_names_and_unlinks_through_the_app_routes() {
        let server = serve(|seen| match (seen.method.as_str(), seen.path.as_str()) {
            ("GET", DEVICES_PATH) => (200, r#"{"devices":[{"id":"a1","kind":"app","label":"notebook · Linux","createdAt":"2026-12-01T12:00:00.000Z","lastUsedAt":"2026-12-18T12:00:00.000Z","current":true},{"id":"b2","kind":"web","label":"Chrome no Mac","createdAt":"2026-12-10T12:00:00.000Z","lastUsedAt":null,"current":false}]}"#.to_string()),
            ("PUT", "/api/app/keys/devices/current") => (200, r#"{"named":true}"#.to_string()),
            ("DELETE", "/api/app/keys/devices/b2") => (200, r#"{"unlinked":true}"#.to_string()),
            _ => (404, r#"{"error":"not-found","message":"Esse aparelho já foi desligado."}"#.to_string()),
        });
        let client = AveiaClient::new(&server.base, "token-do-computador-com-tamanho").unwrap();
        let devices = client.linked_devices().await.unwrap();
        assert_eq!(devices.len(), 2);
        assert!(devices[0].current && !devices[0].is_browser());
        assert!(devices[1].is_browser() && devices[1].last_used_at.is_none());
        client.name_this_device("notebook · Linux").await.unwrap();
        client.unlink_device("b2").await.unwrap();
        let gone = client.unlink_device("c3").await.unwrap_err();
        assert_eq!(gone.to_string(), "Esse aparelho já foi desligado.");
        assert!(client.unlink_device("../keys").await.is_err());
        let seen = server.seen.lock().unwrap();
        assert!(String::from_utf8_lossy(&seen[1].body).contains("notebook · Linux"));
        assert!(seen.iter().all(|request| !request.path.contains("..")));
    }

    #[tokio::test]
    async fn tells_an_unlinked_computer_apart_from_a_refused_token() {
        let server = serve(|seen| match seen.authorization.contains("desligado") {
            true => (401, r#"{"error":"device-unlinked","message":"Este aparelho foi desligado da sua conta."}"#.to_string()),
            false => (401, r#"{"error":"unauthenticated","message":"Token de dispositivo ausente, inválido ou revogado."}"#.to_string()),
        });
        let gone = AveiaClient::new(&server.base, "token-do-computador-desligado").unwrap();
        let refused = AveiaClient::new(&server.base, "token-do-computador-recusado").unwrap();
        assert!(unlinked(&gone.linked_devices().await.unwrap_err()));
        assert!(unlinked(&gone.me().await.unwrap_err()));
        assert!(!unlinked(&refused.linked_devices().await.unwrap_err()));
        assert!(!unlinked(&refused.me().await.unwrap_err()));
    }
}
