import type { ReactElement } from 'react';
import type { AppPhase } from './App';
import { Icon } from './icons';

/**
 * 项目态错误条（REF-FRONT-PERF，2026-10-20）。
 *
 * 背景：App 的 `error` state 原先只在欢迎页渲染。写允许域注册失败（打开项目成功之后）
 * 与授权失败都发生在项目态，用户完全看不见——点完对话框只看到徽章还是「只读」。
 *
 * 口径：
 * - **只在项目态渲染**：欢迎页/开机态仍用 WelcomeView 自己那块错误区，两边不重复；
 * - **文案原样显示**：不截断、不改写、不加前缀；`.notice.error` 的 pre-wrap 保留换行；
 * - **同屏一条 + 可关闭**：App 的 error 是单值 state，`raiseProjectErrorBar` 对同一文案
 *   保持原引用（React 直接 bail out），不会因重复上报叠出第二条；
 * - **形状 = 图标 + 正文 + 出路 + 关闭叉**（告警面一族，2026-11-02）：出路按钮**另起一行**，
 *   不再与正文抢那 420px 的横向空间——中文长 label 挤在一行时正文会被压成窄条；
 * - **错误自带出路**（WRITE-ADMIT-SPLIT 出路①，additive）：这条错误能走哪条路回去，
 *   与文案住在**同一份 state**里 ⇒ 不会出现"话说了、按钮没有"或"按钮还在、话已经不是那条"；
 *   没有出路的错误照旧只显示文案与关闭叉（`action` 缺省即旧行为）。
 * - 纯展示组件，不依赖 kernel 上下文。
 */

/** 项目态该显示哪条错误（welcome / opening / boot 一律返回 null——那几态有各自的错误区） */
export function visibleProjectError(phase: AppPhase, error: string | null): string | null {
  return phase === 'project' && error !== null && error !== '' ? error : null;
}

/**
 * 「屏上该画哪一面」的**唯一**渲染闸（KW4C 段③，纯函数；与 `visibleProjectError`
 * 同一族 phase 查表，所以住同一份文件）。
 *
 * - 判据是**会话**（`sessionRoot` = 游戏根 ∪ 作品目录 ∪ null）而不是 `project`：
 *   段③ 之前这一格写死 `phase === 'project' && project`，于是 `openWorkspaceSession`
 *   设了作品会话却进不了编辑器面——点一枚口上作品等于没反应（S 级缺陷的入口半边）；
 * - 两态过同一道闸：游戏会话带 `project`，作品会话 `project === null` 也进
 *   ProjectView（其 `project` 半边按 `GameProject | null` 自适应，口上域那层在无游戏时
 *   **显式不可用**，判据见 `workspace-folders.ts` 的 gap 表，段②）；
 * - `kernel` 非空由调用方另查（那是装配事实，不是会话事实）。
 */
export function editorSurfaceOpen(
  phase: AppPhase,
  sessionRoot: string | null,
  hasOpenDocuments = false,
): boolean {
  return (phase === 'project' && sessionRoot !== null) || (phase === 'welcome' && hasOpenDocuments);
}

/**
 * 错误条上的出路动作。形状照 `NotificationCenter` 的 `NoticeAction`（`label` + `run`），
 * 多一枚 `title`：作者面去黑话，按钮那几个字说不清的"点下去会发生什么"放悬停里。
 */
export interface ProjectErrorAction {
  readonly label: string;
  readonly title: string;
  readonly run: () => void;
}

/** 项目态错误条的完整状态：一句话 **和它那条出路** 是同一个对象，永不各说各话 */
export interface ProjectErrorBar {
  readonly message: string;
  readonly action: ProjectErrorAction | null;
}

/**
 * 错误条状态替换（同屏只一条、同类不刷屏的唯一入口）。
 * 文案没变且两边都没有出路 ⇒ 保持原引用（同屏不重挂）；只要带出路就一律换新——
 * 动作的执行体抓着这一次的项目目录，屏上不许留旧的那份。
 */
export function raiseProjectErrorBar(previous: ProjectErrorBar | null, next: ProjectErrorBar): ProjectErrorBar | null {
  if (previous === null || previous.message !== next.message) return next;
  if (previous.action === null && next.action === null) return previous;
  return next;
}

export interface ProjectErrorNoticeProps {
  readonly message: string;
  readonly onDismiss: () => void;
  /** 这条错误自带的出路（缺省 = 没有出路，只有文案与关闭叉） */
  readonly action?: ProjectErrorAction | null;
}

/**
 * 常驻错误条的 DOM id（SAVE-BUTTON-IO-SEAM 出路②，2026-10-21）：宿主拒绝态下保存按钮
 * 置灰时以 `aria-describedby` 指到这里——作者按下不了的按钮，悬停与可达性都指回这条
 * 错误条上那颗「允许编辑器写入这个文件夹」。**焦点交接走这条关联而不强行 focus()**：
 * 每次切到被拒项目的标签就抢编辑器焦点，比按不动的按钮更打扰作者。
 */
export const projectErrorNoticeId = 'project-session-error';

export function ProjectErrorNotice({ message, onDismiss, action = null }: ProjectErrorNoticeProps): ReactElement {
  return (
    <div id={projectErrorNoticeId} className="notice error project-session-error" role="alert">
      <span className="notice-icon" aria-hidden="true">
        <Icon name="warning" size={15} />
      </span>
      <div className="notice-body">
        <p className="notice-copy project-session-error-message">{message}</p>
        {action ? (
          <div className="notice-actions">
            <button type="button" className="small toast-action" title={action.title} onClick={action.run}>
              {action.label}
            </button>
          </div>
        ) : null}
      </div>
      <button
        type="button"
        className="ghost small toast-close"
        title="关闭错误提示"
        aria-label="关闭错误提示"
        onClick={onDismiss}
      >
        <Icon name="close" size={13} />
      </button>
    </div>
  );
}
