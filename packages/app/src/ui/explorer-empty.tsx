/**
 * 资源管理器欢迎期空态（对标 VS Code Explorer 的 Welcome 面）。
 *
 * 数据来源（全部 props 注入，本组件不读 kernel / localStorage / 文件系统）：
 *  - 打开的编辑器：焦点组 openTabs 投影 + dirtyPaths + activeFile（ProjectView 组装）；
 *  - 最近项目：App 传给欢迎页的 recent / recentWorkspaces / recentFolders（同一份记录）；
 *  - 动作：打开文件夹 = 宿主 chooseAndOpen；打开文件 = 既有 workbench.openFile 命令；
 *    克隆仓库 = 宿主 clone_repository 的既有入口。
 *
 * 「不静默」边界：
 *  - 缺省回调的按钮一律不画（没有落地面就不摆一个点了没反应的入口）；
 *  - 「还有 N 个」只是读数，不冒充展开按钮——展开动作这一批没有实现。
 *  - 克隆失败把宿主给的原文上屏（role=alert），不吞错。
 */
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Icon } from './icons';
import '../explorer-empty.css';

/** 打开的编辑器行（名字 / 目录已拆好，组件不碰路径规则） */
export interface ExplorerOpenTab {
  readonly path: string;
  readonly name: string;
  /** 灰色目录（相对会话根的显示口径；空串 = 就在根下） */
  readonly dir: string;
  readonly dirty: boolean;
  readonly active: boolean;
}

/** 最近项目行；onOpen 由宿主编排（项目 / 作品 / 普通文件夹三种来源各走各的门） */
export interface ExplorerRecentEntry {
  readonly key: string;
  readonly name: string;
  readonly path: string;
  readonly openedAt: number;
  readonly onOpen: () => void;
}

export interface ExplorerEmptyData {
  readonly openTabs: readonly ExplorerOpenTab[];
  readonly onActivateTab: (path: string) => void;
  readonly onCloseTab: (path: string) => void;
  readonly recent: readonly ExplorerRecentEntry[];
  /** 打开文件夹（系统目录对话框，落点由宿主决定） */
  readonly onOpenFolder?: () => void;
  /** 打开单个文件（既有 workbench.openFile 命令） */
  readonly onOpenFile?: () => void;
  /** 克隆仓库（地址由本面收集，克隆与落点全在宿主既有 Rust 命令里） */
  readonly onCloneRepository?: (url: string) => Promise<void>;
  readonly openFileShortcut?: string | null;
  readonly focusExplorerShortcut?: string | null;
  /** 相对时间基准（单测注入固定值；缺省取此刻） */
  readonly now?: number;
}

const OPEN_TABS_LIMIT = 8;
const RECENT_LIMIT = 6;
const DAY_MS = 86_400_000;

/**
 * 同组行间移动焦点：不做 roving tabindex（那会打乱屏幕阅读器顺序），
 * 行本身就是原生按钮，Tab 仍按 DOM 顺序正常离开；这里只接管方向键。
 * Enter 由按钮原生语义完成（keydown 里拦截一次以防宿主重复触发）。
 */
function handleRowNavigation(
  event: ReactKeyboardEvent<HTMLElement>,
  rowSelector: string,
): void {
  const { key } = event;
  if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End' && key !== 'Enter') {
    return;
  }
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(rowSelector));
  if (rows.length === 0) return;
  const current = rows.indexOf(document.activeElement as HTMLElement);
  if (key === 'Enter') {
    if (current < 0) return;
    event.preventDefault();
    rows[current]?.click();
    return;
  }
  let next = current;
  if (key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % rows.length;
  else if (key === 'ArrowUp') next = current <= 0 ? rows.length - 1 : current - 1;
  else if (key === 'Home') next = 0;
  else next = rows.length - 1;
  event.preventDefault();
  rows[next]?.focus();
}

/**
 * 「上次打开」口语档（与欢迎页同一口径，但刻意不 import WelcomeView——
 * 那个模块是懒加载大块，不能因为一句话把它拖进项目视图的静态链）。
 */
export function formatRecentTime(openedAt: number, now: number): string {
  if (!Number.isFinite(openedAt) || !Number.isFinite(now)) return '时间未知';
  const dayIndex = (ms: number): number => {
    const d = new Date(ms);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  };
  const days = Math.round((dayIndex(now) - dayIndex(openedAt)) / DAY_MS);
  if (days <= 0) return '今天';
  if (days === 1) return '昨天';
  if (days < 7) return `${days} 天前`;
  if (days < 30) return `${Math.floor(days / 7)} 周前`;
  if (days < 365) return `${Math.floor(days / 30)} 个月前`;
  const d = new Date(openedAt);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/** 纯展示组件：node 单测直接喂假数据，不启 Tauri */
export function ExplorerEmpty({
  openTabs,
  onActivateTab,
  onCloseTab,
  recent,
  onOpenFolder,
  onOpenFile,
  onCloneRepository,
  openFileShortcut,
  focusExplorerShortcut,
  now,
}: ExplorerEmptyData): ReactElement {
  const [cloneOpen, setCloneOpen] = useState(false);
  const [cloneUrl, setCloneUrl] = useState('');
  const [cloning, setCloning] = useState(false);
  const [cloneError, setCloneError] = useState<string | null>(null);
  // 两个分区都可折叠；折叠态只活在本组件里，不落存储、不跨挂载记忆。
  const [tabsOpen, setTabsOpen] = useState(true);
  const [recentOpen, setRecentOpen] = useState(true);
  // 「显示全部 / 收起」同样只是本地视图开关，不改注入的数据。
  const [showAllTabs, setShowAllTabs] = useState(false);
  const [showAllRecent, setShowAllRecent] = useState(false);
  const cloneInputRef = useRef<HTMLInputElement>(null);
  const cloneButtonRef = useRef<HTMLButtonElement>(null);

  const visibleTabs = showAllTabs ? openTabs : openTabs.slice(0, OPEN_TABS_LIMIT);
  const visibleRecent = showAllRecent ? recent : recent.slice(0, RECENT_LIMIT);
  const clock = now ?? Date.now();

  // 展开克隆行时把焦点交给地址框；Esc / 成功收起后回焦入口按钮。
  useEffect(() => {
    if (cloneOpen) cloneInputRef.current?.focus();
  }, [cloneOpen]);

  const closeClone = (): void => {
    setCloneOpen(false);
    setCloneUrl('');
    setCloneError(null);
    cloneButtonRef.current?.focus();
  };

  const submitClone = async (): Promise<void> => {
    const url = cloneUrl.trim();
    if (onCloneRepository === undefined || url === '') return;
    setCloning(true);
    setCloneError(null);
    try {
      await onCloneRepository(url);
      closeClone();
    } catch (e: unknown) {
      setCloneError(e instanceof Error ? e.message : String(e));
    } finally {
      setCloning(false);
    }
  };

  return (
    <div className="explorer-empty">
      <section className="ex-section" aria-label="打开的编辑器">
        <h3 className="ex-title">
          <button
            type="button"
            className="ex-section-title"
            aria-expanded={tabsOpen}
            aria-controls="ex-open-tabs"
            onClick={() => setTabsOpen((v) => !v)}
          >
            <Icon name="chevron-right" size="sm" className="ex-chevron" />
            <span>打开的编辑器</span>
          </button>
        </h3>
        <div id="ex-open-tabs" hidden={!tabsOpen}>
          {openTabs.length === 0 ? (
            <div className="ex-quiet">
              <p className="ex-quiet-text">还没有打开的文件。</p>
              {onOpenFile !== undefined ? (
                <button type="button" className="ex-btn" onClick={onOpenFile}>
                  打开文件…
                  {openFileShortcut ? <kbd className="ex-kbd">{openFileShortcut}</kbd> : null}
                </button>
              ) : null}
            </div>
          ) : (
            <>
              <ul
                id="ex-open-tabs-list"
                className="ex-list"
                onKeyDown={(e) => handleRowNavigation(e, '.ex-row-main')}
              >
                {visibleTabs.map((tab) => (
                  <li key={tab.path}>
                    <div className={tab.active ? 'ex-row active' : 'ex-row'}>
                      <button
                        type="button"
                        className="ex-row-main"
                        title={tab.path}
                        onClick={() => onActivateTab(tab.path)}
                      >
                        <Icon name="files" size="md" className="ex-icon" />
                        <span className="ex-name">{tab.name}</span>
                        {tab.dir !== '' ? <span className="ex-dir">{tab.dir}</span> : null}
                        {tab.dirty ? (
                          <span className="ex-dirty" role="img" aria-label="未保存" title="未保存" />
                        ) : null}
                      </button>
                      <button
                        type="button"
                        className="ex-row-close"
                        title={`关闭 ${tab.name}`}
                        aria-label={`关闭 ${tab.name}`}
                        onClick={() => onCloseTab(tab.path)}
                      >
                        <Icon name="close" size="sm" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
              {openTabs.length > OPEN_TABS_LIMIT ? (
                <button
                  type="button"
                  className="ex-more-toggle"
                  aria-expanded={showAllTabs}
                  aria-controls="ex-open-tabs-list"
                  onClick={() => setShowAllTabs((v) => !v)}
                >
                  {showAllTabs ? '收起' : `显示全部 ${openTabs.length} 个`}
                </button>
              ) : null}
            </>
          )}
        </div>
      </section>

      <section className="ex-section" aria-label="未打开文件夹">
        <h3 className="ex-title">未打开文件夹</h3>
        <p className="ex-help">可以打开任意文件夹或单个文件开始工作；只读目录可在打开后授权写入。</p>
        <div className="ex-actions">
          {onOpenFolder !== undefined ? (
            <button type="button" className="ex-btn primary" onClick={onOpenFolder}>
              <Icon name="folder" size="md" />
              打开文件夹
            </button>
          ) : null}
          {onOpenFile !== undefined || onCloneRepository !== undefined ? (
            <div className="ex-sub-actions">
              {onOpenFile !== undefined ? (
                <button type="button" className="ex-btn" onClick={onOpenFile}>
                  打开文件…
                </button>
              ) : null}
              {onCloneRepository !== undefined ? (
                <button
                  ref={cloneButtonRef}
                  type="button"
                  className="ex-btn"
                  aria-expanded={cloneOpen}
                  aria-controls="ex-clone-form"
                  onClick={() => {
                    setCloneOpen((v) => !v);
                    setCloneError(null);
                  }}
                >
                  克隆仓库…
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
        {cloneOpen && onCloneRepository !== undefined ? (
          <form
            id="ex-clone-form"
            className="ex-clone"
            aria-label="克隆仓库"
            onSubmit={(e) => {
              e.preventDefault();
              void submitClone();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                closeClone();
              }
            }}
          >
            <input
              ref={cloneInputRef}
              type="text"
              value={cloneUrl}
              onChange={(e) => setCloneUrl(e.target.value)}
              placeholder="仓库地址"
              aria-label="仓库地址"
              spellCheck={false}
            />
            <button type="submit" className="ex-btn" disabled={cloning || cloneUrl.trim() === ''}>
              {cloning ? '克隆中…' : '克隆'}
            </button>
          </form>
        ) : null}
        {cloneError !== null ? (
          <p className="ex-error" role="alert" aria-live="polite">
            {cloneError}
          </p>
        ) : null}
      </section>

      {visibleRecent.length > 0 ? (
        <section className="ex-section" aria-label="最近项目">
          <h3 className="ex-title">
            <button
              type="button"
              className="ex-section-title"
              aria-expanded={recentOpen}
              aria-controls="ex-recent"
              onClick={() => setRecentOpen((v) => !v)}
            >
              <Icon name="chevron-right" size="sm" className="ex-chevron" />
              <span>最近项目</span>
            </button>
          </h3>
          <div id="ex-recent" hidden={!recentOpen}>
            <ul
              id="ex-recent-list"
              className="ex-list"
              onKeyDown={(e) => handleRowNavigation(e, '.ex-recent')}
            >
              {visibleRecent.map((item) => (
                <li key={item.key}>
                  <button
                    type="button"
                    className="ex-recent"
                    title={item.path}
                    onClick={item.onOpen}
                  >
                    <span className="ex-name">{item.name}</span>
                    <span className="ex-path">{item.path}</span>
                    <span className="ex-time">{formatRecentTime(item.openedAt, clock)}</span>
                  </button>
                </li>
              ))}
            </ul>
            {recent.length > RECENT_LIMIT ? (
              <button
                type="button"
                className="ex-more-toggle"
                aria-expanded={showAllRecent}
                aria-controls="ex-recent-list"
                onClick={() => setShowAllRecent((v) => !v)}
              >
                {showAllRecent ? '收起' : `显示全部 ${recent.length} 个`}
              </button>
            ) : null}
          </div>
        </section>
      ) : null}

      {focusExplorerShortcut || openFileShortcut ? (
        <div className="ex-hints" aria-label="键盘提示">
          {focusExplorerShortcut ? (
            <p>
              <kbd className="ex-kbd">{focusExplorerShortcut}</kbd>
              聚焦资源管理器
            </p>
          ) : null}
          {openFileShortcut ? (
            <p>
              <kbd className="ex-kbd">{openFileShortcut}</kbd>
              打开文件
            </p>
          ) : null}
          <p className="ex-hint-plain">命令面板中可执行「打开文件夹」</p>
        </div>
      ) : null}
    </div>
  );
}

const ExplorerEmptyContext = createContext<ExplorerEmptyData | null>(null);

/** ProjectView 包在壳层外：数据一变只惊动这一枚消费者，不动整棵树 */
export function ExplorerEmptyScope({
  value,
  children,
}: {
  value: ExplorerEmptyData;
  children: ReactNode;
}): ReactElement {
  return <ExplorerEmptyContext.Provider value={value}>{children}</ExplorerEmptyContext.Provider>;
}

/** 面板挂载点（`EmptyFilesPanel`）的实体：只认最近一次注入的那份数据 */
export function ExplorerEmptySlot(): ReactElement | null {
  const data = useContext(ExplorerEmptyContext);
  return data === null ? null : <ExplorerEmpty {...data} />;
}
