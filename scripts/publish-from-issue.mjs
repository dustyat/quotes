#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';

function extractSection(body, headerKeyword) {
  const lines = body.split(/\r?\n/);
  let capturing = false;
  const capturedLines = [];

  for (const line of lines) {
    const isHeader = /^###\s+(.*)/.exec(line);
    if (isHeader) {
      if (capturing) {
        break;
      }
      if (new RegExp(headerKeyword, 'i').test(isHeader[1])) {
        capturing = true;
        continue;
      }
    } else if (capturing) {
      capturedLines.push(line);
    }
  }

  const text = capturedLines.join('\n').trim();
  if (text === '_No response_') return '';
  return text;
}

export function parseIssueBody(body, createdAt = null, rawTitle = null) {
  let content = '';
  let source = '';
  const tags = new Set();
  let mood = '';
  let pinned = false;
  let targetDate = createdAt ? new Date(createdAt) : new Date();

  // 1. 判断是否匹配 Issue Form 模板格式
  const isTemplateMode = /^###\s+.*金句正文/m.test(body);
  const formContent = extractSection(body, '金句正文');

  const cleanPlaceholder = (text) => {
    if (!text) return '';
    const trimmed = text.trim();
    if (/^[（(].*[）)]$/.test(trimmed)) return '';
    return trimmed;
  };

  if (isTemplateMode) {
    // === 结构化模板模式 ===
    content = formContent ? formContent.replace(/^[（(][^）)]*[）)]\s*/i, '').trim() : '';
    if (!content) {
      throw new Error('❌ 模板中的「金句正文」为空，无法发布！');
    }

    // 来源
    source = cleanPlaceholder(extractSection(body, '来源'));

    // 常用标签快捷多选 (- [x] 思考)
    const tagsSection = extractSection(body, '常用标签');
    if (tagsSection) {
      const checkboxMatches = tagsSection.matchAll(/-\s*\[x\]\s*([^\r\n]+)/gi);
      for (const m of checkboxMatches) {
        const tag = m[1].trim();
        if (tag) tags.add(tag);
      }
    }

    // 自定义补充标签 / 通用标签
    const customTags = extractSection(body, '其它补充标签') || extractSection(body, '标签');
    if (customTags) {
      const checkboxMatches = customTags.matchAll(/-\s*\[x\]\s*([^\r\n]+)/gi);
      let foundCheckbox = false;
      for (const m of checkboxMatches) {
        foundCheckbox = true;
        const tag = m[1].trim();
        if (tag) tags.add(tag);
      }
      if (!foundCheckbox) {
        const cleaned = cleanPlaceholder(customTags);
        cleaned.split(/[,，]/).map(t => t.trim()).filter(Boolean).forEach(t => tags.add(t));
      }
    }

    // 心情表情 (如 "💡 (灵感/洞察)" -> "💡")，忽略模板中的 > 提示行
    const rawMood = extractSection(body, '心情');
    if (rawMood) {
      const cleanedMood = rawMood
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(l => l && !l.startsWith('>'))
        .join(' ')
        .trim();
      if (cleanedMood) {
        const firstToken = cleanedMood.split(/\s+/)[0].trim();
        mood = firstToken || cleanedMood;
      }
    }

    // 自定义日期
    const customDateStr = extractSection(body, '自定义发布时间');
    if (customDateStr) {
      const parsed = new Date(customDateStr.replace(/\./g, '-'));
      if (!isNaN(parsed.getTime())) {
        targetDate = parsed;
      }
    }

    // 置顶
    const pinnedSection = extractSection(body, '置顶');
    if (pinnedSection && (/-\s*\[x\]/i.test(pinnedSection) || /true|是/i.test(pinnedSection))) {
      pinned = true;
    }

  } else {
    // === 纯文本自由模式兼容 ===
    let rawText = body.trim();

    // 尝试匹配 "> 来源：xxx" / "> 出处：xxx"
    const sourceMatch = rawText.match(/>\s*(?:来源|出处|作者)[：:]\s*([^\r\n]+)/i);
    if (sourceMatch) {
      source = sourceMatch[1].trim();
      rawText = rawText.replace(sourceMatch[0], '');
    }

    // 尝试匹配 "> 标签：xxx"
    const tagsMatch = rawText.match(/>\s*(?:标签|分类|Tags?)[：:]\s*([^\r\n]+)/i);
    if (tagsMatch) {
      tagsMatch[1].split(/[,，]/).map(t => t.trim()).filter(Boolean).forEach(t => tags.add(t));
      rawText = rawText.replace(tagsMatch[0], '');
    }

    // 尝试匹配 "> 心情：xxx"
    const moodMatch = rawText.match(/>\s*(?:心情|表情|Mood)[：:]\s*([^\r\n]+)/i);
    if (moodMatch) {
      mood = moodMatch[1].trim();
      rawText = rawText.replace(moodMatch[0], '');
    }

    content = rawText.trim();
  }

  if (!content) {
    throw new Error('❌ 未能解析出金句正文内容，请检查 Issue 内容！');
  }

  // 标签自动推导（若留空则根据内容和来源关键词智能生成）
  let finalTags = Array.from(tags);
  if (finalTags.length === 0) {
    const text = `${content} ${source}`.toLowerCase();
    const autoTags = new Set();
    const rules = [
      { tag: '读书笔记', match: /《|》|书籍|作者|摘录|读书/i },
      { tag: '投资', match: /投资|股票|复利|商业|巴菲特|芒格|财富|资本/i },
      { tag: '思考', match: /思考|思维|反思|认知|本质|逻辑|洞察|系统/i },
      { tag: 'AI时代', match: /ai|gpt|llm|人工智能|算法|智能|模型/i },
      { tag: '设计', match: /设计|美学|简约|极简|交互|视觉|工业设计/i },
      { tag: '行动', match: /行动|执行|坚持|习惯|勇气|自律|实践/i },
      { tag: '人生哲学', match: /人生|意义|自由|生命|幸福|哲学|罗素|尼采/i },
      { tag: '创造力', match: /创造|灵感|艺术|写作|创意/i },
    ];
    for (const rule of rules) {
      if (rule.match.test(text)) autoTags.add(rule.tag);
    }
    if (autoTags.size === 0) autoTags.add('思考');
    finalTags = Array.from(autoTags);
  }

  // 心情表情若留空，根据标签及内容语义多维度智能推导
  let finalMood = mood;
  if (!finalMood) {
    const text = `${content} ${source}`.toLowerCase();
    if (/ai|gpt|模型|智能|机器人|代码/i.test(text) || finalTags.includes('AI时代')) finalMood = '🤖';
    else if (/设计|极简|简约|建筑/i.test(text) || finalTags.includes('设计') || finalTags.includes('极简主义')) finalMood = '📐';
    else if (/投资|股票|复利|财富|资本/i.test(text) || finalTags.includes('投资')) finalMood = '📈';
    else if (/行动|专注|执行|自律/i.test(text) || finalTags.includes('行动')) finalMood = '🎯';
    else if (/灵感|创造|艺术/i.test(text) || finalTags.includes('创造力')) finalMood = '🎨';
    else if (/冲突|博弈|牌桌/i.test(text)) finalMood = '♟️';
    else if (/矛盾|爆发/i.test(text)) finalMood = '⚡';
    else if (/秩序|稳定|从容/i.test(text)) finalMood = '🏛️';
    else if (/界限|保护|差评/i.test(text)) finalMood = '🛡️';
    else if (/船|航行|换船/i.test(text)) finalMood = '⛵';
    else if (/系统|黄金期/i.test(text)) finalMood = '⚙️';
    else if (/深渊|前程|高山/i.test(text)) finalMood = '🏔️';
    else if (/照料|自己|生长/i.test(text)) finalMood = '🌱';
    else if (finalTags.includes('读书笔记')) finalMood = '📖';
    else if (finalTags.includes('生活')) finalMood = '☕';
    else if (finalTags.includes('人生哲学')) finalMood = '🕊️';
    else finalMood = '💡';
  }

  // 标题处理：若用户填写则以填写为准，否则根据内容与出处自动生成
  const cleanTitle = (rawTitle || '').trim();
  let finalTitle = '';
  if (cleanTitle && !/^[【\[]?金句发布[】\]]?$/i.test(cleanTitle)) {
    finalTitle = cleanTitle;
  } else {
    const cleanContent = content
      .replace(/^#+\s+/gm, '')
      .replace(/[*_`~>]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const snippet = cleanContent.length > 24 
      ? cleanContent.slice(0, 24) + '...' 
      : cleanContent;

    if (source && source.trim()) {
      finalTitle = `${source.trim()}：“${snippet}”`;
    } else {
      finalTitle = `“${snippet}”`;
    }
  }

  return {
    title: finalTitle,
    content,
    source,
    tags: finalTags,
    mood: finalMood,
    pinned,
    date: targetDate,
  };
}

export function generateMemoFile({ title, content, source, tags, mood, pinned, date }, outputDir) {
  const year = date.getUTCFullYear();
  const month = (date.getUTCMonth() + 1).toString().padStart(2, '0');
  const day = date.getUTCDate().toString().padStart(2, '0');
  const hours = date.getUTCHours().toString().padStart(2, '0');
  const minutes = date.getUTCMinutes().toString().padStart(2, '0');
  const seconds = date.getUTCSeconds().toString().padStart(2, '0');

  const baseFilename = `${year}-${month}-${day}-${hours}${minutes}${seconds}`;
  let filename = `${baseFilename}.md`;
  let counter = 1;

  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  while (fs.existsSync(path.join(outputDir, filename))) {
    filename = `${baseFilename}-${counter++}.md`;
  }

  let frontmatter = `---
date: ${date.toISOString()}
title: "${(title || '').replace(/"/g, '\\"')}"
`;

  if (pinned) {
    frontmatter += `pinned: true\n`;
  }
  if (tags && tags.length > 0) {
    frontmatter += `tags: ${JSON.stringify(tags)}\n`;
  }
  if (source) {
    frontmatter += `source: "${source.replace(/"/g, '\\"')}"\n`;
  }
  if (mood) {
    frontmatter += `mood: "${mood.replace(/"/g, '\\"')}"\n`;
  }
  frontmatter += `likes: 0\n---\n\n`;

  const fullText = frontmatter + content + '\n';
  const filePath = path.join(outputDir, filename);

  fs.writeFileSync(filePath, fullText, 'utf-8');
  return { filename, filePath };
}

// CLI 执行入口
async function main() {
  const isTest = process.argv.includes('--test');

  if (isTest) {
    console.log('🧪 正在运行测试解析用例...');
    const sampleBody = `### 金句正文

反过来想，总是反过来想。
对于复杂的系统，倒过来看问题往往能够带来意想不到的清晰。

### 来源 / 出处 / 作者

查理·芒格 ·《穷查理宝典》

### 常用标签（可快捷多选）

- [x] 思考
- [x] 读书笔记
- [ ] 投资

### 其它补充标签

思维模型, 决策

### 心情 / 微标表情

💡 (灵感/洞察)

### 自定义发布时间（可选）

2026-09-04 14:00:00

### 置顶设置

- [x] 📌 将此条金句置顶在首页最上方
`;

    const parsed = parseIssueBody(sampleBody);
    console.log('✅ 解析结果:', parsed);

    const testDir = path.resolve(process.cwd(), 'src/content/memos');
    const { filename, filePath } = generateMemoFile(parsed, testDir);
    console.log(`🎉 测试文件生成成功: ${filePath}`);

    // 清理测试文件
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      console.log('🧹 测试文件已清理完毕');
    }
    return;
  }

  const issueBody = process.env.ISSUE_BODY;
  const issueCreatedAt = process.env.ISSUE_CREATED_AT;
  const issueTitle = process.env.ISSUE_TITLE || '';

  if (!issueBody) {
    console.error('❌ 缺少环境变量 ISSUE_BODY');
    process.exit(1);
  }

  const parsed = parseIssueBody(issueBody, issueCreatedAt, issueTitle);
  const targetDir = path.resolve(process.cwd(), 'src/content/memos');
  const { filename } = generateMemoFile(parsed, targetDir);

  if (process.env.GITHUB_OUTPUT) {
    // 处理多行兼容
    const safeTitle = (parsed.title || '').replace(/[\r\n]+/g, ' ').trim();
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `memo_title=${safeTitle}\n`);
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `memo_file=src/content/memos/${filename}\n`);
  }

  console.log(`✅ 成功生成金句文件: src/content/memos/${filename}`);
  console.log(`📌 金句标题: ${parsed.title}`);
}

// 仅在直接执行时调用 main
if (process.argv[1] && (path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname) || process.argv[1].endsWith('publish-from-issue.mjs'))) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
