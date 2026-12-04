use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::time::Duration;

use crate::domain::{
    parse_import_text, AiProviderSettings, CoreError, CoreResult, SplitStrategy, TextImportPreview,
    DEFAULT_SPEAKER_NAME,
};

#[derive(Debug, Serialize)]
struct ChatCompletionRequest<'a> {
    model: &'a str,
    messages: Vec<ChatMessage<'a>>,
    temperature: f32,
}

#[derive(Debug, Serialize)]
struct ChatMessage<'a> {
    role: &'a str,
    content: &'a str,
}

#[derive(Debug, Deserialize)]
struct ChatCompletionResponse {
    choices: Vec<ChatChoice>,
}

#[derive(Debug, Deserialize)]
struct ChatChoice {
    message: ChatResponseMessage,
}

#[derive(Debug, Deserialize)]
struct ChatResponseMessage {
    content: Option<String>,
}

pub struct AiChatClient {
    client: Client,
    settings: AiProviderSettings,
}

impl AiChatClient {
    pub fn new(settings: AiProviderSettings) -> CoreResult<Self> {
        let base = settings.base_url.trim();
        if base.is_empty() {
            return Err(CoreError::Validation {
                field: "baseUrl".into(),
                detail: "请先在设置中填写 AI 服务地址（Base URL）".into(),
            });
        }
        if !base.starts_with("http://") && !base.starts_with("https://") {
            return Err(CoreError::Validation {
                field: "baseUrl".into(),
                detail: "AI 服务地址必须以 http:// 或 https:// 开头".into(),
            });
        }
        if settings.model.trim().is_empty() {
            return Err(CoreError::Validation {
                field: "model".into(),
                detail: "请先在设置中填写模型名称（Model）".into(),
            });
        }
        let client = Client::builder()
            .timeout(Duration::from_secs(60))
            .build()
            .map_err(|e| CoreError::Network(format!("初始化 AI 客户端失败: {}", e)))?;
        Ok(Self { client, settings })
    }

    pub fn chat_completions_url(base_url: &str) -> String {
        let trimmed = base_url.trim().trim_end_matches('/');
        if trimmed.ends_with("/chat/completions") {
            trimmed.to_string()
        } else if trimmed.ends_with("/v1") || trimmed.ends_with("/v1beta") {
            format!("{}/chat/completions", trimmed)
        } else {
            format!("{}/v1/chat/completions", trimmed)
        }
    }

    pub async fn chat_completion(
        &self,
        system_prompt: &str,
        user_prompt: &str,
    ) -> CoreResult<String> {
        let url = Self::chat_completions_url(&self.settings.base_url);
        let body = ChatCompletionRequest {
            model: self.settings.model.trim(),
            messages: vec![
                ChatMessage {
                    role: "system",
                    content: system_prompt,
                },
                ChatMessage {
                    role: "user",
                    content: user_prompt,
                },
            ],
            temperature: 0.2,
        };

        let mut req = self.client.post(&url).json(&body);
        let key = self.settings.api_key.trim();
        if !key.is_empty() {
            req = req.bearer_auth(key);
        }

        let resp = req
            .send()
            .await
            .map_err(|e| CoreError::Network(format!("AI 接口请求失败: {}", e)))?;
        let status = resp.status();
        let text = resp
            .text()
            .await
            .map_err(|e| CoreError::Network(format!("读取 AI 响应失败: {}", e)))?;

        if !status.is_success() {
            let snippet: String = text.chars().take(240).collect();
            return Err(CoreError::Network(format!(
                "AI 接口返回错误 ({}): {}",
                status.as_u16(),
                snippet
            )));
        }

        let parsed: ChatCompletionResponse = serde_json::from_str(&text)
            .map_err(|e| CoreError::Network(format!("解析 AI 响应 JSON 失败: {}", e)))?;
        let content = parsed
            .choices
            .into_iter()
            .next()
            .and_then(|c| c.message.content)
            .unwrap_or_default();
        let cleaned = content.trim().to_string();
        if cleaned.is_empty() {
            return Err(CoreError::Network("AI 返回内容为空".into()));
        }
        Ok(cleaned)
    }

    pub async fn test_connection(&self) -> CoreResult<String> {
        self.chat_completion("Reply with OK.", "ping").await
    }
}

pub fn build_ai_import_prompt(existing_speakers: &[String], default_speaker: &str) -> String {
    let fallback = if default_speaker.trim().is_empty() {
        DEFAULT_SPEAKER_NAME
    } else {
        default_speaker.trim()
    };
    let cast_list = if existing_speakers.is_empty() {
        fallback.to_string()
    } else {
        existing_speakers.join("、")
    };

    format!(
        "请将以下文本整理为适合配音朗读的纯文本剧本格式，严格遵守以下规则：\n\
        1. 每个段落占一行，段落之间保留一个空行。\n\
        2. 如有明确章节标题，使用 `# 章节标题` 独占一行。\n\
        3. 每段台词开头必须标注说话人：`[@角色名] 台词内容`。角色名不要包含空格或方括号，长度不超过 24 个字。\n\
        4. 旁白、环境描写或未指明说话人的叙述统一归属 `[@{fallback}]`。\n\
        5. 优先复用已有角色名：{cast_list}。\n\
        6. 按自然口播节奏把过长段落拆成适合单次配音的句子，但不要删改原意。\n\
        7. 严禁输出 `[情绪]`、`[停顿]`、Markdown 粗体/链接、代码块标记或任何额外解释文字，只输出整理后的剧本正文。"
    )
}

pub fn split_text_into_ai_chunks(text: &str, max_chars: usize) -> Vec<String> {
    let normalized = text.replace("\r\n", "\n");
    let mut chunks = Vec::new();
    let mut current = String::new();

    for line in normalized.lines() {
        let line_len = line.chars().count();
        let cur_len = current.chars().count();
        if !current.is_empty() && cur_len + line_len + 1 > max_chars {
            chunks.push(current.trim().to_string());
            current.clear();
        }
        if line_len > max_chars {
            if !current.is_empty() {
                chunks.push(current.trim().to_string());
                current.clear();
            }
            let mut slice = String::new();
            for ch in line.chars() {
                slice.push(ch);
                if slice.chars().count() >= max_chars
                    && matches!(ch, '。' | '！' | '？' | '!' | '?' | '…' | '\n')
                {
                    chunks.push(slice.trim().to_string());
                    slice.clear();
                }
            }
            if !slice.trim().is_empty() {
                chunks.push(slice.trim().to_string());
            }
        } else {
            if !current.is_empty() {
                current.push('\n');
            }
            current.push_str(line);
        }
    }

    if !current.trim().is_empty() {
        chunks.push(current.trim().to_string());
    }
    chunks
}

pub fn strip_markdown_code_fence(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        let body = match rest.find('\n') {
            Some(idx) => &rest[idx + 1..],
            None => rest,
        };
        if let Some(end) = body.rfind("```") {
            return body[..end].trim().to_string();
        }
        return body.trim().to_string();
    }
    trimmed.to_string()
}

pub async fn ai_format_import_text(
    client: &AiChatClient,
    raw_text: &str,
    default_speaker: &str,
    existing_speakers: &[String],
    split_strategy: SplitStrategy,
) -> CoreResult<TextImportPreview> {
    let chunks = split_text_into_ai_chunks(raw_text, 3500);
    if chunks.is_empty() {
        return Err(CoreError::Validation {
            field: "rawText".into(),
            detail: "导入文本不能为空".into(),
        });
    }

    let mut known_speakers: BTreeSet<String> = existing_speakers.iter().cloned().collect();
    if known_speakers.is_empty() {
        known_speakers.insert(if default_speaker.trim().is_empty() {
            DEFAULT_SPEAKER_NAME.to_string()
        } else {
            default_speaker.trim().to_string()
        });
    }

    let mut formatted_parts = Vec::with_capacity(chunks.len());
    for chunk in &chunks {
        let speaker_vec: Vec<String> = known_speakers.iter().cloned().collect();
        let sys_prompt = build_ai_import_prompt(&speaker_vec, default_speaker);
        let resp = client.chat_completion(&sys_prompt, chunk).await?;
        let cleaned = strip_markdown_code_fence(&resp);
        if let Ok(preview) =
            parse_import_text(&cleaned, Some("md"), default_speaker, &speaker_vec, split_strategy)
        {
            for sp in preview.speakers {
                known_speakers.insert(sp.normalized_name);
            }
        }
        formatted_parts.push(cleaned);
    }

    let combined = formatted_parts.join("\n\n");
    parse_import_text(
        &combined,
        Some("md"),
        default_speaker,
        existing_speakers,
        split_strategy,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_chat_completion_urls() {
        assert_eq!(
            AiChatClient::chat_completions_url("https://api.openai.com/v1"),
            "https://api.openai.com/v1/chat/completions"
        );
        assert_eq!(
            AiChatClient::chat_completions_url("https://api.deepseek.com/"),
            "https://api.deepseek.com/v1/chat/completions"
        );
        assert_eq!(
            AiChatClient::chat_completions_url("http://localhost:11434/v1/chat/completions"),
            "http://localhost:11434/v1/chat/completions"
        );
    }

    #[test]
    fn strips_code_fences_and_chunks_long_text() {
        let fenced = "```markdown\n[@旁白] 你好。\n```";
        assert_eq!(strip_markdown_code_fence(fenced), "[@旁白] 你好。");

        let long = vec!["第一段测试话语。"; 120].join("\n");
        let chunks = split_text_into_ai_chunks(&long, 300);
        assert!(chunks.len() >= 3);
        assert!(chunks.iter().all(|c| !c.is_empty()));
    }

    #[test]
    fn prompt_includes_cast_and_forbids_emotion_pause() {
        let prompt = build_ai_import_prompt(&["旁白".into(), "张三".into()], "旁白");
        assert!(prompt.contains("旁白、张三"));
        assert!(prompt.contains("[情绪]"));
        assert!(prompt.contains("[停顿]"));
    }
}
