//! Test-only protocol model; the caller supplies stub tools.
use serde_json::{json, Value};

pub struct Protocol {
    data: Value,
    version: String,
    negotiated: Option<String>,
}

impl Protocol {
    pub fn new(version: &str) -> Self {
        Self {
            data: serde_json::from_str(include_str!("../../../src/mcp_protocol_data.json"))
                .expect("generated MCP protocol data"),
            version: version.to_owned(),
            negotiated: None,
        }
    }

    pub fn tool_result(text: &str, is_error: bool, version: Option<&str>) -> Value {
        let data: Value = serde_json::from_str(include_str!("../../../src/mcp_protocol_data.json"))
            .expect("generated MCP protocol data");
        let mut result = serde_json::Map::new();
        if version.is_some_and(|v| {
            data["resultTypeProtocols"]
                .as_array()
                .expect("protocols")
                .iter()
                .any(|p| p.as_str() == Some(v))
        }) {
            result.insert("resultType".into(), json!("complete"));
        }
        result.insert("content".into(), json!([{ "type": "text", "text": text }]));
        if is_error {
            result.insert("isError".into(), json!(true));
        }
        Value::Object(result)
    }

    // The callback is intentionally abstract: no tool parity is implied.
    fn message<F>(&mut self, msg: &Value, call: &mut F) -> Option<Value>
    where
        F: FnMut(Option<&Value>, Option<&Value>, Option<&str>) -> Result<Value, String>,
    {
        let Some(obj) = msg.as_object() else {
            return Some(
                json!({"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"Invalid Request"}}),
            );
        };
        let method = obj.get("method").and_then(Value::as_str);
        if matches!(
            method,
            Some("notifications/initialized" | "notifications/cancelled")
        ) {
            return None;
        }
        let params = obj.get("params");
        let result = match method {
            Some("initialize") => {
                let protocols = self.data["protocols"].as_array().expect("protocols");
                let requested = params.and_then(|p| p.get("protocolVersion"));
                let selected = requested
                    .filter(|r| protocols.contains(r))
                    .unwrap_or_else(|| protocols.last().expect("protocols not empty"));
                self.negotiated = selected.as_str().map(str::to_owned);
                json!({"protocolVersion":selected,"capabilities":{"tools":{}},"serverInfo":{"name":"stop-ai-slop","version":self.version}})
            }
            Some("ping") => json!({}),
            Some("tools/list") => json!({"tools":self.data["tools"]}),
            Some("tools/call") => call(
                params.and_then(|p| p.get("name")),
                params.and_then(|p| p.get("arguments")),
                self.negotiated.as_deref(),
            )
            .unwrap_or_else(|error| Self::tool_result(&error, true, self.negotiated.as_deref())),
            _ => {
                return obj.get("id").map(|id| json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Method not found"}}));
            }
        };
        let mut response = json!({"jsonrpc":"2.0","result":result});
        if let Some(id) = obj.get("id") {
            response
                .as_object_mut()
                .expect("object")
                .insert("id".into(), id.clone());
        }
        Some(response)
    }

    pub fn handle<F>(&mut self, msg: &Value, mut call: F) -> Option<Value>
    where
        F: FnMut(Option<&Value>, Option<&Value>, Option<&str>) -> Result<Value, String>,
    {
        if let Some(batch) = msg.as_array() {
            if batch.is_empty() {
                return Some(
                    json!({"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"Invalid Request"}}),
                );
            }
            let results: Vec<_> = batch
                .iter()
                .filter_map(|item| self.message(item, &mut call))
                .collect();
            if results.is_empty() {
                None
            } else {
                Some(Value::Array(results))
            }
        } else {
            self.message(msg, &mut call)
        }
    }
}
