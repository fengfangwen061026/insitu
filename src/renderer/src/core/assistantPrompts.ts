import type { AssistantMode, AssistantScope } from '@shared/ipc'

export interface AssistantQuickPrompt {
  label: string
  prompt: string
  mode?: AssistantMode
}

/** 根据当前助手作用范围与单文档导读进度生成快捷指令列表 */
export function getAssistantQuickPrompts(
  scopeType: AssistantScope['type'],
  hasNextStart: boolean
): AssistantQuickPrompt[] {
  if (scopeType === 'doc') {
    return [
      {
        label: hasNextStart ? '继续导读' : '开始导读',
        prompt: hasNextStart
          ? '请按当前导读进度继续讲解下一节，保持术语先解释、讲清设计动机并附检查题的节奏。'
          : '请先简述这篇文档的整体结构，然后开始第一节的逐节导读。',
        mode: 'tutor'
      },
      {
        label: '讲解当前位置',
        prompt: '请结合我当前的阅读位置，讲解这部分要回答什么问题、怎么做、以及为什么这样设计。',
        mode: 'tutor'
      },
      {
        label: '抽查我',
        prompt: '请根据当前文档已读内容，出 1 道聚焦核心原理与设计动机的检查题抽查我，等我回答后再点评。',
        mode: 'tutor'
      },
      {
        label: '整理我的笔记',
        prompt: '请结合我在这篇文档中标注的高亮与精读笔记，按主题梳理成结构化的精读总结，并指出我可能遗漏的关键论点。',
        mode: 'qa'
      },
      {
        label: '汇总术语表',
        prompt: '请汇总这篇文档最重要的核心术语，每个术语用一句大白话解释并标出原文位置。',
        mode: 'qa'
      }
    ]
  }

  return [
    {
      label: '概览文档',
      prompt: '请概览当前范围内的所有文档，列出每篇的核心主题、内容类型和主要结论。'
    },
    {
      label: '跨文档对比',
      prompt: '请梳理当前范围内各文档之间的共同主题、互补之处与观点差异，并注明来源文档。'
    },
    {
      label: '推荐阅读顺序',
      prompt: '请根据这些文档的关联性和难度，为我推荐一条合理的阅读顺序并说明原因。'
    },
    {
      label: '汇总核心术语',
      prompt: '请汇总当前知识库中反复出现或最关键的核心术语，并注明各自出自哪篇文档。'
    }
  ]
}

export function formatAssistantScopeValue(scope: AssistantScope): string {
  if (scope.type === 'doc') return `doc:${scope.docId}`
  if (scope.type === 'folder') return `folder:${scope.folderId}`
  return 'all'
}

export function parseAssistantScopeValue(val: string): AssistantScope | null {
  if (val === 'all') return { type: 'all' }
  if (val.startsWith('folder:')) {
    const folderId = val.slice(7)
    return folderId ? { type: 'folder', folderId } : null
  }
  if (val.startsWith('doc:')) {
    const docId = val.slice(4)
    return docId ? { type: 'doc', docId } : null
  }
  return null
}
