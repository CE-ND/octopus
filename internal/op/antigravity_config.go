package op

import (
	"encoding/json"
	"fmt"
	"strings"
)

// Antigravity CLI（agy）从 ~/.gemini/config/config.json 顶层读取 Enterprise Gateway。
// 网关与 Google 登录互斥：gateway.enabled 为 true 时 agy 只走网关。
// 这里只改写 gateway 与可选的 models，保留 plugins / userSettings / caCertPath 等用户字段。
const (
	antigravityDefaultMaxTokens       = 131072
	antigravityDefaultMaxOutputTokens = 8192
)

// Antigravity 把“思考强度”建模成独立的模型变体：选择一个等级实际上是在选择
// <modelId>-low / -medium / -high / -xhigh 这样的模型 ID，再由客户端把后缀
// 还原成基础模型 ID + thinking level 发往网关。只在 models.list 里写基础模型时，
// 模型选择器只会显示默认等级，没有可切换的思考强度。
var antigravityThinkingLevelsByModel = map[string][]string{
	"gemini-4-neon":     {"low", "medium", "high", "xhigh"},
	"gemini-4-hydrogen": {"low", "medium", "high", "xhigh"},
	"gemini-4-carbon":   {"low", "medium", "high"},
	"gemini-4-argon":    {"low", "medium", "high"},
	"gemini-3.8-flash":  {"low", "medium", "high"},
	"gemini-3.7-flash":  {"low", "medium", "high"},
	"gemini-3.6-flash":  {"low", "medium", "high"},
	"gemini-3.5-flash":  {"low", "medium", "high"},
	"gemini-3.1-pro":    {"low", "high"},
}

func antigravityThinkingLevels(modelID string) []string {
	return antigravityThinkingLevelsByModel[strings.ToLower(strings.TrimSpace(modelID))]
}

func setJSONValue(parent map[string]json.RawMessage, key string, value any) {
	encoded, _ := json.Marshal(value)
	parent[key] = encoded
}

// mergeAntigravityConfig 生成 Antigravity CLI 的网关配置补丁。
// selectedModel 为空时保留现有 models 不动，由 agy 自行向网关查询模型列表。
func mergeAntigravityConfig(content, apiKey, apiBaseURL, selectedModel string) (string, error) {
	root := map[string]json.RawMessage{}
	if strings.TrimSpace(content) != "" {
		if err := json.Unmarshal([]byte(content), &root); err != nil {
			return "", fmt.Errorf("config.json is not valid JSON: %w", err)
		}
	}
	if root == nil {
		root = map[string]json.RawMessage{}
	}

	gateway, err := geminiJSONObject(root, "gateway")
	if err != nil {
		return "", err
	}
	setJSONValue(gateway, "enabled", true)
	setGeminiJSONString(gateway, "url", apiBaseURL)
	setGeminiJSONString(gateway, "apiKey", apiKey)
	setGeminiJSONString(gateway, "wireProtocol", "genai")
	customHeaders, err := geminiJSONObject(gateway, "customHeaders")
	if err != nil {
		return "", err
	}
	// agy 既发 Authorization: Bearer，也支持 x-goog-api-key；Octopus 的 Gemini
	// 入站同时接受两者，这里补上后者以兼容只校验该头的转发链路。
	setGeminiJSONString(customHeaders, "x-goog-api-key", apiKey)
	setGeminiJSONObject(gateway, "customHeaders", customHeaders)
	setGeminiJSONObject(root, "gateway", gateway)

	if selectedModel != "" {
		models, err := geminiJSONObject(root, "models")
		if err != nil {
			return "", err
		}
		setGeminiJSONString(models, "defaultModelId", selectedModel)
		list, err := antigravityModelList(models)
		if err != nil {
			return "", err
		}
		list = antigravityUpsertModel(list, selectedModel)
		list = antigravityAddThinkingVariants(list, selectedModel)
		setJSONValue(models, "list", list)
		setGeminiJSONObject(root, "models", models)
	}

	out, err := json.MarshalIndent(root, "", "  ")
	if err != nil {
		return "", err
	}
	return string(out) + "\n", nil
}

func antigravityModelList(models map[string]json.RawMessage) ([]map[string]json.RawMessage, error) {
	raw, ok := models["list"]
	if !ok || strings.TrimSpace(string(raw)) == "" || strings.TrimSpace(string(raw)) == "null" {
		return nil, nil
	}
	var list []map[string]json.RawMessage
	if err := json.Unmarshal(raw, &list); err != nil {
		return nil, fmt.Errorf("models.list must be an array: %w", err)
	}
	return list, nil
}

func antigravityUpsertModel(list []map[string]json.RawMessage, modelID string) []map[string]json.RawMessage {
	for _, item := range list {
		var existing string
		if raw, ok := item["modelId"]; ok {
			_ = json.Unmarshal(raw, &existing)
		}
		if existing == modelID {
			ensureAntigravityModelLimits(item, modelID)
			return list
		}
	}
	entry := map[string]json.RawMessage{}
	setGeminiJSONString(entry, "modelId", modelID)
	ensureAntigravityModelLimits(entry, modelID)
	return append(list, entry)
}

// antigravityAddThinkingVariants 为基础模型补齐思考强度变体。
// 变体继承基础模型的 token/图片能力，但刻意不写 displayName，让 Antigravity
// 使用内置目录中的 “(Low)”/“(Medium)”/“(High)”/“(XHigh)” 名称。
func antigravityAddThinkingVariants(list []map[string]json.RawMessage, modelID string) []map[string]json.RawMessage {
	levels := antigravityThinkingLevels(modelID)
	if len(levels) == 0 {
		return list
	}
	var base map[string]json.RawMessage
	for _, item := range list {
		var existing string
		if raw, ok := item["modelId"]; ok {
			_ = json.Unmarshal(raw, &existing)
		}
		if existing == modelID {
			base = item
			break
		}
	}
	if base == nil {
		return list
	}
	for _, level := range levels {
		variantID := modelID + "-" + level
		if antigravityModelExists(list, variantID) {
			continue
		}
		entry := map[string]json.RawMessage{}
		setGeminiJSONString(entry, "modelId", variantID)
		for _, key := range []string{"maxTokens", "maxOutputTokens", "supportsImages"} {
			if value, ok := base[key]; ok {
				entry[key] = value
			}
		}
		ensureAntigravityModelLimits(entry, variantID)
		list = append(list, entry)
	}
	return list
}

func antigravityModelExists(list []map[string]json.RawMessage, modelID string) bool {
	for _, item := range list {
		var existing string
		if raw, ok := item["modelId"]; ok {
			_ = json.Unmarshal(raw, &existing)
		}
		if existing == modelID {
			return true
		}
	}
	return false
}

// ensureAntigravityModelLimits 为模型补齐 agy 需要的上下文/输出/图片能力。
// 优先使用 models.dev 同步来的元数据；缺失时回退到保守默认值，避免只写 modelId
// 导致 agy 报 maxMessageTokens must be positive，或模型选择器缺少关键信息。
func ensureAntigravityModelLimits(entry map[string]json.RawMessage, modelID string) {
	metadata, hasMetadata := LLMMetadataGet(modelID)
	if hasMetadata {
		if metadata.MaxTokens > 0 && !positiveJSONInt(entry, "maxTokens") {
			setJSONValue(entry, "maxTokens", metadata.MaxTokens)
		}
		if metadata.MaxOutputTokens > 0 && !positiveJSONInt(entry, "maxOutputTokens") {
			setJSONValue(entry, "maxOutputTokens", metadata.MaxOutputTokens)
		}
		if metadata.SupportsImages {
			if _, exists := entry["supportsImages"]; !exists {
				setJSONValue(entry, "supportsImages", true)
			}
		}
	}
	if !positiveJSONInt(entry, "maxTokens") {
		setJSONValue(entry, "maxTokens", antigravityDefaultMaxTokens)
	}
	if !positiveJSONInt(entry, "maxOutputTokens") {
		setJSONValue(entry, "maxOutputTokens", antigravityDefaultMaxOutputTokens)
	}
}

// mergeAntigravitySettings 更新 agy 自己的 settings.json 的模型选择。
// agy 启动时会用 settings.json 的 model 覆盖 config.json 的 models.defaultModelId；
// 不更新这里，用户会看到 CLI 仍停留在旧模型。其余 fields（trustedWorkspaces 等）保留。
func mergeAntigravitySettings(content, selectedModel string) (string, error) {
	root := map[string]json.RawMessage{}
	if strings.TrimSpace(content) != "" {
		if err := json.Unmarshal([]byte(content), &root); err != nil {
			return "", fmt.Errorf("settings.json is not valid JSON: %w", err)
		}
	}
	if root == nil {
		root = map[string]json.RawMessage{}
	}
	if selectedModel != "" {
		setGeminiJSONString(root, "model", selectedModel)
	}
	out, err := json.MarshalIndent(root, "", "  ")
	if err != nil {
		return "", err
	}
	return string(out) + "\n", nil
}

func positiveJSONInt(values map[string]json.RawMessage, key string) bool {
	raw, ok := values[key]
	if !ok {
		return false
	}
	var value int64
	if err := json.Unmarshal(raw, &value); err != nil {
		return false
	}
	return value > 0
}
