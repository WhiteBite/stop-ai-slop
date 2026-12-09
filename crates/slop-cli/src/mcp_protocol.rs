//! Stateful JSON-RPC dispatch shared by the native MCP server and its probe.
use serde_json::{json, Value};

pub const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
const MODERN_PROTOCOL: &str = "2026-07-28";
const META_PROTOCOL_VERSION: &str = "io.modelcontextprotocol/protocolVersion";
const META_CLIENT_CAPABILITIES: &str = "io.modelcontextprotocol/clientCapabilities";
const META_SERVER_INFO: &str = "io.modelcontextprotocol/serverInfo";
const MCP_CACHE_TTL_MS: u64 = 3_600_000;

pub struct Protocol {
    data: Value,
    version: String,
    negotiated: Option<String>,
    ready: bool,
}

impl Protocol {
    pub fn new(version: &str) -> Self {
        Self {
            data: serde_json::from_str(include_str!("mcp_protocol_data.json"))
                .expect("generated MCP protocol data"),
            version: version.to_owned(),
            negotiated: None,
            ready: false,
        }
    }

    pub fn tool_result(text: &str, is_error: bool, version: Option<&str>) -> Value {
        let data: Value = serde_json::from_str(include_str!("mcp_protocol_data.json"))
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

    fn has_result_type(&self, version: Option<&str>) -> bool {
        version.is_some_and(|v| {
            self.data["resultTypeProtocols"]
                .as_array()
                .expect("protocols")
                .iter()
                .any(|p| p.as_str() == Some(v))
        })
    }

    fn complete_result(&self, mut result: Value, version: Option<&str>) -> Value {
        if self.has_result_type(version) {
            result
                .as_object_mut()
                .expect("result object")
                .insert("resultType".into(), json!("complete"));
        }
        result
    }

    // The caller supplies the actual tool implementations.
    fn message<F>(&mut self, msg: &Value, call: &mut F, allow_initialized: bool) -> Option<Value>
    where
        F: FnMut(Option<&Value>, Option<&Value>, Option<&str>) -> Result<Value, String>,
    {
        let invalid = || json!({"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"Invalid Request"}});
        let Some(obj) = msg.as_object() else {
            return Some(invalid());
        };
        let method = obj
            .get("method")
            .and_then(Value::as_str)
            .filter(|m| !m.is_empty());
        let valid_id = obj.get("id").is_none_or(|id| {
            id.is_string()
                || id
                    .as_i64()
                    .is_some_and(|n| (-9_007_199_254_740_991..=9_007_199_254_740_991).contains(&n))
                || id.as_u64().is_some_and(|n| n <= 9_007_199_254_740_991)
                || id.as_f64().is_some_and(|n| {
                    n.is_finite() && n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0
                })
        });
        if obj.get("jsonrpc").and_then(Value::as_str) != Some("2.0")
            || method.is_none()
            || !valid_id
        {
            return Some(invalid());
        }
        let method = method.expect("validated method");
        let Some(id) = obj.get("id") else {
            if allow_initialized
                && method == "notifications/initialized"
                && self.negotiated.is_some()
                && !self.ready
                && obj.get("params").is_none_or(Value::is_object)
            {
                self.ready = true;
            }
            return None;
        };
        if method.starts_with("notifications/") {
            return Some(invalid());
        }
        let params = obj.get("params");
        let bad_params =
            || json!({"jsonrpc":"2.0","id":id,"error":{"code":-32602,"message":"Invalid params"}});
        if params.is_some_and(|p| !p.is_object())
            || (method == "initialize"
                && params
                    .and_then(|p| p.get("protocolVersion"))
                    .and_then(Value::as_str)
                    .is_none_or(|s| s.is_empty()))
            || (method == "tools/call"
                && params
                    .and_then(|p| p.get("name"))
                    .and_then(Value::as_str)
                    .is_none_or(|s| s.is_empty()))
        {
            return Some(bad_params());
        }
        if ![
            "initialize",
            "ping",
            "server/discover",
            "tools/list",
            "tools/call",
        ]
        .contains(&method)
        {
            return Some(
                json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Method not found"}}),
            );
        }
        let protocols = self.data["protocols"].as_array().expect("protocols");
        let mut meta_version = None;
        if let Some(meta) = params.and_then(|p| p.get("_meta")) {
            let Some(meta) = meta.as_object() else {
                return Some(bad_params());
            };
            if let Some(requested) = meta.get(META_PROTOCOL_VERSION) {
                let Some(requested) = requested.as_str().filter(|s| !s.is_empty()) else {
                    return Some(bad_params());
                };
                if !protocols.iter().any(|p| p.as_str() == Some(requested)) {
                    return Some(
                        json!({"jsonrpc":"2.0","id":id,"error":{"code":-32022,"message":"Unsupported protocol version","data":{"requested":requested,"supported":protocols}}}),
                    );
                }
                if !meta
                    .get(META_CLIENT_CAPABILITIES)
                    .is_some_and(Value::is_object)
                {
                    return Some(bad_params());
                }
                meta_version = Some(requested.to_owned());
            }
        }
        if method == "initialize" && self.negotiated.is_some() {
            return Some(
                json!({"jsonrpc":"2.0","id":id,"error":{"code":-32002,"message":"MCP session is already initialized"}}),
            );
        }
        if !["initialize", "ping", "server/discover"].contains(&method)
            && meta_version.as_deref() != Some(MODERN_PROTOCOL)
            && !self.ready
        {
            return Some(
                json!({"jsonrpc":"2.0","id":id,"error":{"code":-32002,"message":"MCP session is not ready"}}),
            );
        }
        let effective_version = meta_version.clone().or_else(|| self.negotiated.clone());
        let result = match Some(method) {
            Some("initialize") => {
                // Legacy initialize validates only protocolVersion: old clients omit capabilities/clientInfo.
                let requested = params.and_then(|p| p.get("protocolVersion"));
                let selected = requested
                    .filter(|r| protocols.contains(r))
                    .unwrap_or_else(|| protocols.last().expect("protocols not empty"));
                self.negotiated = selected.as_str().map(str::to_owned);
                self.complete_result(
                    json!({"protocolVersion":selected,"capabilities":{"tools":{}},"serverInfo":{"name":"stop-ai-slop","version":self.version}}),
                    self.negotiated.as_deref(),
                )
            }
            Some("ping") => self.complete_result(json!({}), effective_version.as_deref()),
            Some("server/discover") => {
                if meta_version.is_none() {
                    return Some(bad_params());
                }
                json!({
                    "resultType":"complete",
                    "supportedVersions":protocols,
                    "capabilities":{"tools":{}},
                    "_meta":{META_SERVER_INFO:{"name":"stop-ai-slop","version":self.version}},
                    "ttlMs":MCP_CACHE_TTL_MS,
                    "cacheScope":"public"
                })
            }
            Some("tools/list") => {
                let mut result = self.complete_result(
                    json!({"tools":self.data["tools"]}),
                    effective_version.as_deref(),
                );
                if self.has_result_type(effective_version.as_deref()) {
                    let obj = result.as_object_mut().expect("result object");
                    obj.insert("ttlMs".into(), json!(MCP_CACHE_TTL_MS));
                    obj.insert("cacheScope".into(), json!("public"));
                }
                result
            }
            Some("tools/call") => {
                let name = params.and_then(|p| p.get("name")).and_then(Value::as_str);
                let known = name.is_some_and(|name| {
                    self.data["tools"]
                        .as_array()
                        .expect("tools")
                        .iter()
                        .any(|tool| tool.get("name").and_then(Value::as_str) == Some(name))
                });
                let args = params.and_then(|p| p.get("arguments"));
                if !known || args.is_some_and(|args| !args.is_object()) {
                    return Some(bad_params());
                }
                call(
                    params.and_then(|p| p.get("name")),
                    args,
                    effective_version.as_deref(),
                )
                .unwrap_or_else(|error| {
                    Self::tool_result(&error, true, effective_version.as_deref())
                })
            }
            _ => unreachable!("validated method"),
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
            // Batch is removed from modern MCP; kept as an unadvertised compatibility extension.
            if batch.is_empty()
                || batch.len() > 4096
                || batch
                    .iter()
                    .filter(|v| v.get("method").and_then(Value::as_str) == Some("tools/call"))
                    .count()
                    > 32
            {
                return Some(
                    json!({"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"Invalid Request"}}),
                );
            }
            // The initialization response cannot precede another item in this batch.
            let allow_initialized = !batch
                .iter()
                .any(|v| v.get("method").and_then(Value::as_str) == Some("initialize"));
            let mut results = Vec::new();
            let mut bytes = 2usize;
            for item in batch {
                if let Some(response) = self.message(item, &mut call, allow_initialized) {
                    let len = serde_json::to_vec(&response)
                        .expect("JSON value serializes")
                        .len();
                    bytes = bytes.saturating_add(len).saturating_add(1);
                    if bytes > MAX_RESPONSE_BYTES {
                        return Some(
                            json!({"jsonrpc":"2.0","id":null,"error":{"code":-32603,"message":"MCP response exceeds 8 MiB"}}),
                        );
                    }
                    results.push(response);
                }
            }
            if results.is_empty() {
                None
            } else {
                Some(Value::Array(results))
            }
        } else {
            self.message(msg, &mut call, true)
        }
    }
}
