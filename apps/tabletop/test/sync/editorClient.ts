import { Driver } from "@tldraw/driver";
import { atom, computed } from "@tldraw/state";
import { TLSyncClient, type TLPersistentClientSocket, type TLPresenceMode } from "@tldraw/sync-core";
import {
  Box,
  createPresenceStateDerivation,
  createTLStore,
  defaultAddFontsFromNode,
  defaultBindingUtils,
  defaultShapeTools,
  defaultShapeUtils,
  defaultTools,
  Editor,
  tipTapDefaultExtensions,
  UserRecordType,
  type TLRecord,
  type TLStore,
} from "tldraw";
import { clearStaleSelectionOnPointerDown } from "../../src/client/clearStaleSelectionOnPointerDown";
import { MtgCardShapeUtil } from "../../src/client/shapes/MtgCardShapeUtil";
import { MtgCounterShapeUtil } from "../../src/client/shapes/MtgCounterShapeUtil";
import { MtgCounterTool } from "../../src/client/shapes/MtgCounterTool";
import { MtgLifeCounterShapeUtil } from "../../src/client/shapes/MtgLifeCounterShapeUtil";
import { MtgTitleShapeUtil } from "../../src/client/shapes/MtgTitleShapeUtil";
import { MtgZoneShapeUtil } from "../../src/client/shapes/MtgZoneShapeUtil";

/** TablePage's list, so the store's schema is the browser's. */
export const shapeUtils = [...defaultShapeUtils, MtgCardShapeUtil, MtgZoneShapeUtil, MtgCounterShapeUtil, MtgLifeCounterShapeUtil, MtgTitleShapeUtil];

/** A browser window's worth of canvas. jsdom lays nothing out, so the Editor is told its size. */
const VIEWPORT = new Box(0, 0, 1280, 800);
/** TablePage's TABLE_EXTENT: the camera fits the whole table on mount. */
const TABLE_EXTENT = new Box(-2802, -1612, 5604, 3164);

/**
 * A player's tab as the browser runs it: a tldraw `Editor` over the store `useSync` builds,
 * with the app's shape utils and the selection fix `TablePage` installs on mount. The Editor
 * exists once the table has loaded, as `<Tldraw>` mounts only then. Players act through
 * `driver`, which sends the Editor the pointer and key events a browser would.
 */
export interface EditorClient {
  readonly kind: "editor";
  readonly store: TLStore;
  readonly sync: TLSyncClient<TLRecord, TLStore>;
  isLoaded(): boolean;
  syncErrors(): string[];
  documentRecords(): TLRecord[];
  /** The mounted Editor; throws before the table loads. */
  editor(): Editor;
  driver(): Driver;
  /**
   * One input event, as the browser delivers it: if the Editor throws while handling it, the
   * error is reported and the tab carries on to the next event.
   */
  input(event: (driver: Driver) => void): void;
  /** What crashed the Editor, if it has: a browser would show tldraw's crash screen in place of the table. */
  crash(): unknown;
  close(): void;
}

export interface EditorClientOptions {
  userName: string;
  onUncaughtError(error: unknown): void;
}

export function startEditorClient(socket: TLPersistentClientSocket, { userName, onUncaughtError }: EditorClientOptions): EditorClient {
  const currentUser = atom("currentUser", UserRecordType.create({ id: UserRecordType.createId(userName), name: userName, color: "#4465e9" }));
  const store = createTLStore({
    shapeUtils,
    bindingUtils: defaultBindingUtils,
    assets: { upload: async () => ({ src: "" }), resolve: (asset) => asset.props.src },
    users: { currentUser, resolve: () => null },
  });
  const presence = createPresenceStateDerivation(currentUser)(store);
  const otherSessions = store.query.ids("instance_presence");
  let editor: Editor | null = null;
  let driver: Driver | null = null;
  let mountScheduled: ReturnType<typeof setTimeout> | null = null;
  const errors: string[] = [];
  let closed = false;

  function mount() {
    if (closed) return;
    editor = new Editor({
      store,
      shapeUtils,
      bindingUtils: defaultBindingUtils,
      tools: [...defaultTools, ...defaultShapeTools, MtgCounterTool],
      options: { text: { addFontsFromNode: defaultAddFontsFromNode, tipTapConfig: { extensions: tipTapDefaultExtensions } } },
      getContainer: () => document.body,
      initialState: "select",
      user: { userPreferences: computed("prefs", () => ({ id: userName, name: userName, color: "#4465e9" })), setUserPreferences: () => {} },
    });
    editor.updateViewportScreenBounds(VIEWPORT);
    editor.zoomToBounds(TABLE_EXTENT, { inset: 24 });
    clearStaleSelectionOnPointerDown(editor);
    driver = new Driver(editor);
  }

  const sync = new TLSyncClient<TLRecord, TLStore>({
    store,
    socket,
    presence,
    presenceMode: computed<TLPresenceMode>("presenceMode", () => (otherSessions.get().size === 0 ? "solo" : "full")),
    onLoad() {
      if (!mountScheduled) mountScheduled = setTimeout(mount, 0);
    },
    onSyncError(reason) {
      errors.push(reason);
    },
    onAfterConnect() {
      store.ensureStoreIsUsable();
    },
  });

  const mounted = () => {
    if (!editor || !driver) throw new Error(`${userName}'s table hasn't loaded`);
    return { editor, driver };
  };

  return {
    kind: "editor",
    store,
    sync,
    isLoaded: () => editor !== null,
    syncErrors: () => [...errors],
    documentRecords: () => store.allRecords().filter((r) => store.scopedTypes.document.has(r.typeName)),
    editor: () => mounted().editor,
    driver: () => mounted().driver,
    crash: () => editor?.getCrashingError() ?? null,
    input(event) {
      const { driver } = mounted();
      try {
        event(driver);
      } catch (error) {
        onUncaughtError(error);
      }
    },
    close() {
      closed = true;
      if (mountScheduled) clearTimeout(mountScheduled);
      driver?.dispose();
      editor?.dispose();
      sync.close();
      store.dispose();
    },
  };
}
