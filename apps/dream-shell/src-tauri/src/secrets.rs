//! 系统钥匙串（macOS Keychain / Windows Credential Manager）：模型提供商 API 密钥的持久化。
//!
//! 边界（与安全方案对齐）：
//! - service 固定 `com.ainovelstudio.desktop`，account 为 `provider:<providerId>`；
//! - 只接受非空 `providerId` 与非空 `secret`：空 id / 全空白密钥一律拒绝，不写入；
//! - 读取不存在的条目返回 `None`（不报错）；删除不存在的条目幂等成功；
//! - 错误文本只描述「哪一步失败 + 底层错误摘要」，**绝不含密钥原文**，命令里也不打印日志；
//! - 真实 Keychain 访问封装在 [`NativeBackend`]；单测用内存后端，`cargo test` 不触碰系统钥匙串；
//! - 密钥只存在系统钥匙串，不写 `workspace.sqlite3`、不进 `ProviderConfig`、不进前端存储。

use keyring::Entry;

/// 钥匙串 service（与 Tauri identifier 一致）。
pub const SERVICE: &str = "com.ainovelstudio.desktop";

/// account 命名：`provider:<providerId>`（providerId 去首尾空白）。
pub fn account_for(provider_id: &str) -> String {
    format!("provider:{}", provider_id.trim())
}

/// 统一的可读错误文案：指出失败步骤 + 底层摘要，**不含密钥**。
/// keyring::Error 的 Display 只给平台错误摘要 / 条目计数（见 keyring 3.x error.rs），不打印密码。
fn wrap_err(action: &str, detail: impl std::fmt::Display) -> String {
    format!("系统钥匙串访问失败（{action}）：{detail}")
}

fn validate_provider(provider_id: &str) -> Result<String, String> {
    let id = provider_id.trim();
    if id.is_empty() {
        return Err("provider id 不能为空".to_string());
    }
    Ok(id.to_string())
}

/// 空 / 全空白密钥拒绝；合法值去首尾空白后返回（与前端 MemoryVault 的 trim 语义一致）。
fn validate_secret(secret: &str) -> Result<&str, String> {
    let value = secret.trim();
    if value.is_empty() {
        return Err("密钥不能为空".to_string());
    }
    Ok(value)
}

/// 钥匙串后端抽象：生产用 [`NativeBackend`]，测试用内存实现（避免 `cargo test` 弹 Keychain 授权）。
pub trait KeyringBackend {
    fn set(&self, account: &str, secret: &str) -> Result<(), String>;
    /// 不存在返回 `Ok(None)`；其它错误返回 `Err`。
    fn get(&self, account: &str) -> Result<Option<String>, String>;
    /// 不存在视为成功（幂等）。
    fn delete(&self, account: &str) -> Result<(), String>;
}

/// 真实后端：keyring 3.x（features: apple-native / windows-native）。
pub struct NativeBackend;

impl KeyringBackend for NativeBackend {
    fn set(&self, account: &str, secret: &str) -> Result<(), String> {
        let entry = Entry::new(SERVICE, account).map_err(|e| e.to_string())?;
        entry.set_password(secret).map_err(|e| e.to_string())
    }

    fn get(&self, account: &str) -> Result<Option<String>, String> {
        let entry = Entry::new(SERVICE, account).map_err(|e| e.to_string())?;
        match entry.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    fn delete(&self, account: &str) -> Result<(), String> {
        let entry = Entry::new(SERVICE, account).map_err(|e| e.to_string())?;
        match entry.delete_credential() {
            Ok(()) => Ok(()),
            Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

/// 密钥存取门面：校验 + account 映射 + 后端调用（业务逻辑与系统 API 解耦，便于单测）。
pub struct SecretStore<B: KeyringBackend> {
    backend: B,
}

impl<B: KeyringBackend> SecretStore<B> {
    pub fn new(backend: B) -> Self {
        Self { backend }
    }

    pub fn set(&self, provider_id: &str, secret: &str) -> Result<(), String> {
        let id = validate_provider(provider_id)?;
        let value = validate_secret(secret)?;
        self.backend
            .set(&account_for(&id), value)
            .map_err(|e| wrap_err("写入", e))
    }

    pub fn get(&self, provider_id: &str) -> Result<Option<String>, String> {
        let id = validate_provider(provider_id)?;
        self.backend
            .get(&account_for(&id))
            .map_err(|e| wrap_err("读取", e))
    }

    pub fn has(&self, provider_id: &str) -> Result<bool, String> {
        Ok(self.get(provider_id)?.is_some())
    }

    pub fn delete(&self, provider_id: &str) -> Result<(), String> {
        let id = validate_provider(provider_id)?;
        self.backend
            .delete(&account_for(&id))
            .map_err(|e| wrap_err("删除", e))
    }
}

/* ================= 命令层使用的便捷函数（真实系统钥匙串） ================= */

pub fn secret_set(provider_id: &str, secret: &str) -> Result<(), String> {
    SecretStore::new(NativeBackend).set(provider_id, secret)
}

pub fn secret_get(provider_id: &str) -> Result<Option<String>, String> {
    SecretStore::new(NativeBackend).get(provider_id)
}

pub fn secret_has(provider_id: &str) -> Result<bool, String> {
    SecretStore::new(NativeBackend).has(provider_id)
}

pub fn secret_delete(provider_id: &str) -> Result<(), String> {
    SecretStore::new(NativeBackend).delete(provider_id)
}

/* ================= 测试（内存后端，不触碰真实钥匙串） ================= */

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashMap;

    #[derive(Default)]
    struct MemoryBackend {
        items: RefCell<HashMap<String, String>>,
        fail_with: Option<String>,
    }

    impl MemoryBackend {
        fn failing(message: &str) -> Self {
            Self { items: RefCell::new(HashMap::new()), fail_with: Some(message.to_string()) }
        }
        fn guard(&self) -> Result<(), String> {
            match &self.fail_with {
                Some(msg) => Err(msg.clone()),
                None => Ok(()),
            }
        }
    }

    impl KeyringBackend for MemoryBackend {
        fn set(&self, account: &str, secret: &str) -> Result<(), String> {
            self.guard()?;
            self.items.borrow_mut().insert(account.to_string(), secret.to_string());
            Ok(())
        }
        fn get(&self, account: &str) -> Result<Option<String>, String> {
            self.guard()?;
            Ok(self.items.borrow().get(account).cloned())
        }
        fn delete(&self, account: &str) -> Result<(), String> {
            self.guard()?;
            self.items.borrow_mut().remove(account);
            Ok(())
        }
    }

    #[test]
    fn service_and_account_shape() {
        assert_eq!(SERVICE, "com.ainovelstudio.desktop");
        assert_eq!(account_for("acme"), "provider:acme");
        assert_eq!(account_for("  acme  "), "provider:acme");
    }

    #[test]
    fn rejects_empty_provider_id() {
        let store = SecretStore::new(MemoryBackend::default());
        for bad in ["", "   ", "\t\n"] {
            assert!(store.set(bad, "value").is_err(), "set 应拒绝空 id");
            assert!(store.get(bad).is_err(), "get 应拒绝空 id");
            assert!(store.has(bad).is_err(), "has 应拒绝空 id");
            assert!(store.delete(bad).is_err(), "delete 应拒绝空 id");
        }
        assert!(store.get("real").unwrap().is_none());
    }

    #[test]
    fn rejects_empty_or_blank_secret_without_writing() {
        let store = SecretStore::new(MemoryBackend::default());
        for bad in ["", "   ", "\t\n"] {
            assert!(store.set("acme", bad).is_err(), "空密钥应被拒绝");
        }
        assert!(!store.has("acme").unwrap());
        assert!(store.get("acme").unwrap().is_none());
    }

    #[test]
    fn missing_entry_is_none_and_delete_is_idempotent() {
        let store = SecretStore::new(MemoryBackend::default());
        assert!(store.get("ghost").unwrap().is_none());
        assert!(!store.has("ghost").unwrap());
        // 删除不存在的条目视为成功（幂等）
        assert!(store.delete("ghost").is_ok());
        assert!(store.delete("ghost").is_ok());
    }

    #[test]
    fn set_get_has_overwrite_delete_roundtrip() {
        let store = SecretStore::new(MemoryBackend::default());
        store.set("acme", "first-value").unwrap();
        assert!(store.has("acme").unwrap());
        assert_eq!(store.get("acme").unwrap().as_deref(), Some("first-value"));

        // 覆盖写
        store.set("acme", "second-value").unwrap();
        assert_eq!(store.get("acme").unwrap().as_deref(), Some("second-value"));

        // 不同 provider 互不影响
        store.set("beta", "beta-value").unwrap();
        assert_eq!(store.get("beta").unwrap().as_deref(), Some("beta-value"));

        store.delete("acme").unwrap();
        assert!(!store.has("acme").unwrap());
        assert!(store.get("acme").unwrap().is_none());
        assert_eq!(store.get("beta").unwrap().as_deref(), Some("beta-value"));
    }

    #[test]
    fn secret_is_trimmed_on_write_and_ids_are_trimmed() {
        let backend = MemoryBackend::default();
        let store = SecretStore::new(backend);
        store.set("  acme  ", "  value-1  ").unwrap();
        assert_eq!(store.get("acme").unwrap().as_deref(), Some("value-1"));
        // 落库的 account 为规范化后的 provider:<id>
        assert_eq!(store.get(" acme").unwrap().as_deref(), Some("value-1"));
    }

    #[test]
    fn backend_errors_are_wrapped_and_never_contain_secret() {
        let secret = "very-secret-token-value";
        let store = SecretStore::new(MemoryBackend::failing("钥匙串被锁定"));
        let err = store.set("acme", secret).unwrap_err();
        assert!(err.contains("系统钥匙串访问失败"), "错误文案应可读: {err}");
        assert!(err.contains("写入"), "应指出失败的步骤: {err}");
        assert!(!err.contains(secret), "错误文案不得包含密钥原文: {err}");

        let err = store.get("acme").unwrap_err();
        assert!(!err.contains(secret));
        let err = store.delete("acme").unwrap_err();
        assert!(!err.contains(secret));
        assert!(store.has("acme").is_err());
    }

    #[test]
    fn keyring_error_display_is_safe() {
        // keyring::Error 的 Display 只给平台错误摘要 / 条目计数，不含密码
        let msg = wrap_err("读取", keyring::Error::NoEntry);
        assert!(msg.contains("系统钥匙串访问失败（读取）"));
        assert!(msg.contains("No matching entry"));
    }
}
