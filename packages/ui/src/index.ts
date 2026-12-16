export * from "./bridge.js";
export { ActivityPill, type ActivityPillProps } from "./components/ActivityPill.js";
export { FloatingWidget, type FloatingWidgetProps } from "./components/FloatingWidget.js";
export { MessageBubble, type MessageBubbleProps } from "./components/MessageBubble.js";
export { OverlayApp } from "./components/OverlayApp.js";
export { PermissionPill, type PermissionPillProps } from "./components/PermissionPill.js";
export { PromptBar, type PromptBarProps } from "./components/PromptBar.js";
export { SelectionOverlay, type SelectionOverlayProps } from "./components/SelectionOverlay.js";
export {
  useVoiceRecorder,
  type UseVoiceRecorderOptions,
  type UseVoiceRecorderResult,
  type VoiceRecorderStatus,
} from "./hooks/useVoiceRecorder.js";
export {
  acceptGhostSuggestion,
  computeWidgetShapeRect,
  renderSafeMarkdown,
  shouldSkipSelectionForKey,
  type GhostAcceptResult,
  type KeyFilterInput,
  type MarkdownRenderOptions,
  type WidgetRectInput,
} from "./utils/ui-logic.js";
