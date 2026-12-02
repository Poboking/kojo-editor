import { useEffect, useState, type ReactElement } from 'react';
import {
  USER_SNIPPET_LANGUAGES,
  UserSnippetError,
  createUserSnippetStore,
  type UserSnippet,
  type UserSnippetLanguage,
  type UserSnippetProblem,
  type UserSnippetStore,
} from './user-snippets';
import { pushSnippets, snippetKv } from './snippets-settings-bridge';
import { KitSelect } from '../ui-kit';

/**
 * 「片段」设置页（EDW-POLISH，2026-12-01 组长批）。
 *
 * 真源全部在 `ui/user-snippets.ts`（校验、判重、坏文件 fail-closed）与
 * `monaco/user-snippet-completion.ts`（补全提供方）。本页只做三件事：
 * ① 列表（按语言分组，逐条可点开编辑 / 可删）；② 表单（新建与修改共用）；③ 保存后
 * 经 `pushSnippets` **热刷新**补全表——不重启、不重装 provider。
 *
 * 几条刻意的取舍：
 * - **语言不可改**（改语言 = 删一条 + 加一条）：存储的主键是 (language, prefix)，
 *   就地换语言会让"这条还在不在"变得含糊。
 * - 失败一律**原样上屏**（`UserSnippetError.message` 已是人话），不把校验码翻成第二套话。
 * - 坏文件（`corrupt-store`）时页面顶部一条 warn：能列出多少给多少，但保存按钮禁用——
 *   从空表起写会把盘上那份坏文件悄悄覆盖（`user-snippets.ts` 的 fail-closed 口径）。
 */

const PROBLEM_HINT: Partial<Record<UserSnippetProblem, string>> = {
  'corrupt-store': '片段表在盘上是坏的，先修好或删掉再改（保存已禁用）。',
};

type Draft = {
  language: UserSnippetLanguage;
  prefix: string;
  name: string;
  body: string;
  description: string;
};

const EMPTY_DRAFT: Draft = { language: 'erb', prefix: '', name: '', body: '', description: '' };

export function SnippetSettingsSection(): ReactElement {
  const [list, setList] = useState<readonly UserSnippet[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<UserSnippet | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  /**
   * 存储句柄：kv 由 `App` 启动时注册（桥只搬引用），构造实现在本页
   * （本页走懒边，`user-snippets` 的真身不因此进开机图）。
   */
  const store: UserSnippetStore | null = (() => {
    const kv = snippetKv<Parameters<typeof createUserSnippetStore>[0]>();
    return kv === null ? null : createUserSnippetStore(kv);
  })();

  const reload = (): void => {
    if (store === null) {
      setLoadError('编辑器还没准备好（内核未装配），稍后再打开这一页。');
      return;
    }
    void store.load().then((result) => {
      setList(result.snippets);
      setLoadError(result.error);
    });
  };

  useEffect(reload, []);

  const blocked = store === null || loadError !== null;

  const startNew = (): void => {
    setEditing(null);
    setDraft(EMPTY_DRAFT);
    setProblem(null);
    setNote(null);
  };

  const startEdit = (snippet: UserSnippet): void => {
    setEditing(snippet);
    setDraft({
      language: snippet.language,
      prefix: snippet.prefix,
      name: snippet.name,
      body: snippet.body,
      description: snippet.description ?? '',
    });
    setProblem(null);
    setNote(null);
  };

  const save = (): void => {
    if (store === null || blocked) return;
    setBusy(true);
    setProblem(null);
    const input = {
      language: draft.language,
      prefix: draft.prefix,
      name: draft.name,
      body: draft.body,
      ...(draft.description.trim() === '' ? {} : { description: draft.description }),
    };
    const run =
      editing === null
        ? store.add(input)
        : store.update({ language: editing.language, prefix: editing.prefix }, {
            prefix: input.prefix,
            name: input.name,
            body: input.body,
            ...(input.description === undefined ? {} : { description: input.description }),
          });
    void run
      .then((next) => {
        setList(next);
        pushSnippets(next);
        setNote(editing === null ? '已新增，补全已热刷新。' : '已保存，补全已热刷新。');
        if (editing === null) setDraft(EMPTY_DRAFT);
        else {
          const saved = next.find(
            (s) => s.language === input.language && s.prefix === input.prefix,
          );
          setEditing(saved ?? null);
        }
      })
      .catch((e: unknown) => {
        setProblem(
          e instanceof UserSnippetError
            ? e.message
            : e instanceof Error
              ? e.message
              : String(e),
        );
      })
      .finally(() => setBusy(false));
  };

  const remove = (snippet: UserSnippet): void => {
    if (store === null || blocked) return;
    setBusy(true);
    void store
      .remove({ language: snippet.language, prefix: snippet.prefix })
      .then((next) => {
        setList(next);
        pushSnippets(next);
        setNote('已删除。');
        if (editing !== null && editing.language === snippet.language && editing.prefix === snippet.prefix) {
          startNew();
        }
      })
      .catch((e: unknown) => setProblem(e instanceof UserSnippetError ? e.message : String(e)))
      .finally(() => setBusy(false));
  };

  return (
    <div className="settings-group snippet-settings" data-settings-key="snippets.page">
      <div role="heading" aria-level={4} className="settings-group-title">
        片段
      </div>
      <p className="settings-hint">
        {'片段是输入前缀后出现在补全里的模板（`$1` / `${1:名字}` 由编辑器展开）。保存后立即生效，不必重启。'}
      </p>
      {loadError !== null ? (
        <p className="settings-hint settings-warn" role="alert">
          {loadError}
        </p>
      ) : null}
      {note !== null ? <p className="settings-hint settings-note">{note}</p> : null}

      <div className="snippet-list">
        {USER_SNIPPET_LANGUAGES.map((lang) => {
          const items = list.filter((s) => s.language === lang);
          if (items.length === 0) return null;
          return (
            <div key={lang} className="snippet-group">
              <div className="snippet-group-title">{lang}</div>
              {items.map((s) => (
                <div
                  key={`${s.language}:${s.prefix}`}
                  className={`snippet-row${editing !== null && editing.language === s.language && editing.prefix === s.prefix ? ' is-active' : ''}`}
                >
                  <button type="button" className="snippet-row-main" onClick={() => startEdit(s)} title="编辑这条片段">
                    <code className="snippet-prefix">{s.prefix}</code>
                    <span className="snippet-name">{s.name}</span>
                    {s.description !== undefined && s.description !== '' ? (
                      <span className="snippet-desc">{s.description}</span>
                    ) : null}
                  </button>
                  <button
                    type="button"
                    className="snippet-row-del"
                    onClick={() => remove(s)}
                    disabled={busy || blocked}
                    title="删除这条片段"
                  >
                    删除
                  </button>
                </div>
              ))}
            </div>
          );
        })}
        {list.length === 0 && loadError === null ? (
          <p className="settings-hint">还没有片段。新建一条试试（例如前缀 `try`，正文含 `$1`）。</p>
        ) : null}
      </div>

      <div className="snippet-form" data-settings-key="snippets.form">
        <div className="snippet-form-head">
          <strong>{editing === null ? '新建片段' : `编辑：${editing.prefix}`}</strong>
          {editing !== null ? (
            <button type="button" className="ghost" onClick={startNew}>
              改为新建
            </button>
          ) : null}
        </div>
        <label className="snippet-field">
          <span>语言</span>
          <KitSelect
            value={draft.language}
            onChange={(next) => setDraft({ ...draft, language: next as UserSnippetLanguage })}
            disabled={busy || editing !== null}
            ariaLabel="片段语言"
            title={editing !== null ? '语言不可改（改语言 = 删一条 + 加一条）' : undefined}
            options={USER_SNIPPET_LANGUAGES.map((l) => ({ value: l, label: l }))}
          />
        </label>
        <label className="snippet-field">
          <span>前缀</span>
          <input
            value={draft.prefix}
            onChange={(e) => setDraft({ ...draft, prefix: e.target.value })}
            placeholder="try"
            disabled={busy}
          />
        </label>
        <label className="snippet-field">
          <span>名字</span>
          <input
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            placeholder="出错处理骨架"
            disabled={busy}
          />
        </label>
        <label className="snippet-field snippet-field-wide">
          <span>正文</span>
          <textarea
            value={draft.body}
            onChange={(e) => setDraft({ ...draft, body: e.target.value })}
            rows={5}
            placeholder={'TRYCALL $1\nCATCH\n\t$2\nENDCATCH'}
            disabled={busy}
          />
        </label>
        <label className="snippet-field snippet-field-wide">
          <span>备注（可选）</span>
          <input
            value={draft.description}
            onChange={(e) => setDraft({ ...draft, description: e.target.value })}
            placeholder="什么时候用它"
            disabled={busy}
          />
        </label>
        {problem !== null ? (
          <p className="settings-hint settings-warn" role="alert">
            {problem}
          </p>
        ) : loadError !== null && PROBLEM_HINT['corrupt-store'] !== undefined ? (
          <p className="settings-hint settings-warn">{PROBLEM_HINT['corrupt-store']}</p>
        ) : null}
        <div className="snippet-form-actions">
          <button type="button" className="primary" onClick={save} disabled={busy || blocked}>
            {editing === null ? '新增片段' : '保存修改'}
          </button>
        </div>
      </div>
    </div>
  );
}
