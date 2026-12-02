use super::{read_bounded, BrokerError, BrokerResult, MAX_BYTES};
use reqwest::{blocking::Client, redirect::Policy, StatusCode};
use serde::Deserialize;
use std::{io::Read, path::Path, time::Duration};
use zeroize::Zeroizing;

// The management key is only for this local CPA. Never send it via an HTTP
// proxy, follow a redirect, or take the endpoint from a grant or IPC argument.
const AUTH_FILES: &str = "http://127.0.0.1:8317/v0/management/auth-files";

#[derive(Clone)]
pub(super) struct CpaManagement {
    client: Client,
    key: Zeroizing<String>,
    endpoint: String,
}

impl CpaManagement {
    pub(super) fn from_env() -> BrokerResult<Option<Self>> {
        let Some(path) = std::env::var_os("NOTRACE_BROKER_CPA_MANAGEMENT_KEY_FILE") else {
            return Ok(None);
        };
        let raw = read_bounded(Path::new(&path), 4096).map_err(|_| BrokerError::Config)?;
        let key = std::str::from_utf8(&raw)
            .map_err(|_| BrokerError::Config)?
            .trim_end_matches(['\r', '\n']);
        if key.is_empty() || !key.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(BrokerError::Config);
        }
        Self::new(AUTH_FILES, key).map(Some)
    }

    pub(super) fn new(endpoint: &str, key: &str) -> BrokerResult<Self> {
        let client = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(2))
            .timeout(Duration::from_secs(5))
            .build()
            .map_err(|_| BrokerError::Config)?;
        Ok(Self {
            client,
            key: Zeroizing::new(key.to_owned()),
            endpoint: endpoint.to_owned(),
        })
    }

    fn name(path: &Path) -> BrokerResult<&str> {
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or(BrokerError::ConsumerConflict)?;
        if !name.ends_with(".json")
            || name.trim() != name
            || name.contains(['/', '\\'])
            || name.chars().any(char::is_control)
        {
            return Err(BrokerError::ConsumerConflict);
        }
        Ok(name)
    }

    pub(super) fn remove(&self, path: &Path) -> BrokerResult<()> {
        #[derive(Deserialize)]
        struct Receipt {
            status: String,
        }
        let response = self
            .client
            .delete(&self.endpoint)
            .query(&[("name", Self::name(path)?)])
            .bearer_auth(self.key.as_str())
            .send()
            .map_err(|_| BrokerError::Storage)?;
        // A concurrent removal is only a success if the caller subsequently
        // observes both an absent file and an absent CPA inventory entry.
        if response.status() == StatusCode::NOT_FOUND {
            return Ok(());
        }
        if response.status() == StatusCode::CONFLICT {
            return Err(BrokerError::ConsumerConflict);
        }
        if response.status() != StatusCode::OK {
            return Err(BrokerError::Storage);
        }
        let receipt: Receipt =
            serde_json::from_reader(response.take(4096)).map_err(|_| BrokerError::Storage)?;
        if receipt.status != "ok" {
            return Err(BrokerError::Storage);
        }
        Ok(())
    }

    pub(super) fn verify_absent(&self, path: &Path) -> BrokerResult<()> {
        #[derive(Deserialize)]
        struct Inventory {
            files: Vec<serde::de::IgnoredAny>,
        }
        let response = self
            .client
            .get(&self.endpoint)
            .query(&[("name", Self::name(path)?)])
            .bearer_auth(self.key.as_str())
            .send()
            .map_err(|_| BrokerError::Storage)?;
        if response.status() != StatusCode::OK {
            return Err(BrokerError::Storage);
        }
        let inv: Inventory =
            serde_json::from_reader(response.take(MAX_BYTES)).map_err(|_| BrokerError::Storage)?;
        if !inv.files.is_empty() {
            return Err(BrokerError::ConsumerConflict);
        }
        Ok(())
    }
}
