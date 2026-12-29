//! The two-step confirmation of a risky batch: the first call is refused and
//! hands out a token, the second one must bring it back. A token is good once,
//! for a while, for the exact SQL on the exact database it was given for, so
//! no single call can approve itself.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use crate::bridge::new_token;
use crate::db::ConnectionConfig;

/// Long enough for the user to read the SQL and answer.
const VALIDITY: Duration = Duration::from_secs(15 * 60);

/// What a confirmation is about.
#[derive(Clone)]
pub struct WriteRequest {
    pub project: PathBuf,
    pub database_id: Option<String>,
    pub connection: ConnectionConfig,
    pub sql: String,
}

impl WriteRequest {
    fn is_same(&self, other: &Self) -> bool {
        self.project == other.project
            && self.database_id == other.database_id
            && self.connection.is_same_target(&other.connection)
            && self.sql == other.sql
    }
}

struct Pending {
    token: String,
    request: WriteRequest,
    given_at: Instant,
}

#[derive(Default)]
pub struct Confirmations(Vec<Pending>);

impl Confirmations {
    pub fn give_token(&mut self, request: WriteRequest) -> Result<String, String> {
        self.forget_old();
        let token = new_token()?;
        self.0.push(Pending {
            token: token.clone(),
            request,
            given_at: Instant::now(),
        });
        Ok(token)
    }

    /// Use `token` for `request`. A token brought with another request is
    /// refused and lost.
    pub fn use_token(&mut self, token: &str, request: &WriteRequest) -> Result<(), String> {
        self.forget_old();
        let pending = self
            .0
            .iter()
            .position(|pending| pending.token == token)
            .map(|index| self.0.remove(index));
        match pending {
            Some(pending) if pending.request.is_same(request) => Ok(()),
            _ => Err(
                "Refused: this confirmation_token is not valid for this SQL on this database (a \
                 token works once, for the exact same call). Nothing was run. Call execute_write \
                 again without a token to get another one."
                    .into(),
            ),
        }
    }

    fn forget_old(&mut self) {
        self.0
            .retain(|pending| pending.given_at.elapsed() < VALIDITY);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(sql: &str, path: &str) -> WriteRequest {
        WriteRequest {
            project: "/p/shop.graft".into(),
            database_id: None,
            connection: ConnectionConfig::Sqlite { path: path.into() },
            sql: sql.into(),
        }
    }

    #[test]
    fn a_token_works_once_for_the_same_call() {
        let mut confirmations = Confirmations::default();
        let asked = request("DELETE FROM t", "/a.db");
        let token = confirmations.give_token(asked.clone()).unwrap();
        assert!(confirmations.use_token("true", &asked).is_err());
        assert!(confirmations.use_token(&token, &asked).is_ok());
        assert!(confirmations.use_token(&token, &asked).is_err());
    }

    #[test]
    fn a_token_is_lost_on_another_call() {
        for other in [
            request("DELETE FROM users", "/a.db"),
            request("DELETE FROM t", "/b.db"),
        ] {
            let mut confirmations = Confirmations::default();
            let asked = request("DELETE FROM t", "/a.db");
            let token = confirmations.give_token(asked.clone()).unwrap();
            assert!(confirmations.use_token(&token, &other).is_err());
            assert!(confirmations.use_token(&token, &asked).is_err());
        }
    }
}
