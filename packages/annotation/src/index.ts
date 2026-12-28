// Annotation_Package entry point.
export type {
  ApiClient,
  ApiErrorKind,
  ApiResult,
  AuthProvider,
  FeedbackChangeEvent,
  MarkupPatch,
  MarkupStateItem,
  PanelFeedbackItem,
  PanelHost,
  SignInResult,
  Storage,
  ThreadDTO,
  Unsubscribe,
} from "./hosts";
export {
  assignPinNumbers,
  createFeedbackStore,
  type FeedbackLoadState,
  type FeedbackMarkup,
  type FeedbackStore,
  type FeedbackStoreGroupItem,
  type FeedbackStoreItem,
  type FeedbackStoreOptions,
} from "./feedback-store";
export {
  createInPagePanel,
  POLL_INTERVAL_MS,
  UNLOCATED_LABEL,
  type InPagePanel,
  type InPagePanelOptions,
} from "./in-page-panel";
export { REATTACH_TIMEOUT_MS } from "./reattach";
export {
  AnnotationInitError,
  initAnnotation,
  type AnnotationArgument,
  type AnnotationHandle,
  type AnnotationOptions,
} from "./init";
