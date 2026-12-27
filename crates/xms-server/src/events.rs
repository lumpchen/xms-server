//! Server-sent events: live progress for scans, jobs and (later) streamed Q&A answers.

use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::response::sse::{Event, KeepAlive, Sse};
use futures_util::stream::{self, Stream};
use serde::Serialize;
use tokio::sync::broadcast;

use crate::context::AppContext;

#[derive(Debug, Clone, Serialize)]
pub struct ServerEvent {
    pub event: String,
    pub payload: serde_json::Value,
}

#[derive(Clone)]
pub struct EventBus {
    tx: broadcast::Sender<ServerEvent>,
}

impl Default for EventBus {
    fn default() -> Self {
        Self::new()
    }
}

impl EventBus {
    pub fn new() -> Self {
        let (tx, _) = broadcast::channel(512);
        Self { tx }
    }

    /// Publish an event to every connected browser. No listeners is not an error.
    pub fn emit<T: Serialize>(&self, event: &str, payload: T) {
        let payload = serde_json::to_value(payload).unwrap_or(serde_json::Value::Null);
        let _ = self.tx.send(ServerEvent { event: event.to_string(), payload });
    }

    pub fn subscribe(&self) -> broadcast::Receiver<ServerEvent> {
        self.tx.subscribe()
    }
}

/// `GET /api/events` — SSE stream of all server events.
pub async fn events(State(ctx): State<Arc<AppContext>>) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let rx = ctx.events.subscribe();
    let stream = stream::unfold(rx, |mut rx| async move {
        loop {
            match rx.recv().await {
                Ok(ev) => {
                    let msg = Event::default().event(ev.event).json_data(ev.payload).unwrap_or_else(|_| Event::default().comment("bad payload"));
                    return Some((Ok::<_, Infallible>(msg), rx));
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => return None,
            }
        }
    });
    Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(15)).text("keep-alive"))
}
