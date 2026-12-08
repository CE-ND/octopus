package op

import (
	"strings"
	"sync"
)

// LLMMetadata 是从 models.dev 同步的模型能力元数据，仅用于生成 agent 配置时
// 填充上下文/输出/图片能力；不写入 LLM 价格表，也不改变模型路由行为。
type LLMMetadata struct {
	MaxTokens       int
	MaxOutputTokens int
	SupportsImages  bool
}

var llmMetadataStore = struct {
	sync.RWMutex
	byName map[string]LLMMetadata
}{
	byName: make(map[string]LLMMetadata),
}

// LLMMetadataSet 由价格同步任务写入 models.dev 的模型元数据。
func LLMMetadataSet(name string, metadata LLMMetadata) {
	name = strings.ToLower(strings.TrimSpace(name))
	if name == "" {
		return
	}
	llmMetadataStore.Lock()
	llmMetadataStore.byName[name] = metadata
	llmMetadataStore.Unlock()
}

// LLMMetadataGet 按模型名读取元数据；名称大小写不敏感。
func LLMMetadataGet(name string) (LLMMetadata, bool) {
	name = strings.ToLower(strings.TrimSpace(name))
	if name == "" {
		return LLMMetadata{}, false
	}
	llmMetadataStore.RLock()
	metadata, ok := llmMetadataStore.byName[name]
	llmMetadataStore.RUnlock()
	return metadata, ok
}
