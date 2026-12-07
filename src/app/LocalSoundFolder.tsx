import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { FOLDER_ENTRY_LIMIT, listSoundFolder, type FolderListing, type SoundDirectory } from "../samples/folders";
import { ChevronGlyph, FolderGlyph, FolderOpenGlyph, CloseGlyph } from "../ui/icons";
import { hint } from "../ui/hint";

const PAGE_SIZE = 200;
type FolderState = { kind: "checking" | "permission" | "unavailable" } | { kind: "ready"; listing: FolderListing };

interface Props {
  handle: SoundDirectory;
  path: string;
  depth: number;
  color: string;
  filter: string;
  chosen: ReadonlyMap<string, boolean>;
  onToggle: (path: string, open: boolean) => void;
  renderFile: (handle: FileSystemFileHandle, path: string) => ReactNode;
  /** A top-level folder: takes it off the browser's list. */
  onRemove?: () => void;
}

async function readFolder(handle: SoundDirectory, request: boolean): Promise<FolderState> {
  try {
    const permission = request ? await handle.requestPermission?.() : await handle.queryPermission?.();
    if (permission && permission !== "granted") return { kind: "permission" };
    return { kind: "ready", listing: await listSoundFolder(handle) };
  } catch (error) {
    return { kind: error instanceof DOMException && error.name === "NotAllowedError" ? "permission" : "unavailable" };
  }
}

export function LocalSoundFolder(props: Props) {
  const { handle, path, depth, color, filter, chosen, onToggle, renderFile, onRemove } = props;
  const open = chosen.get(path) ?? false;
  const [state, setState] = useState<FolderState>({ kind: "checking" });
  const [visible, setVisible] = useState(PAGE_SIZE);
  const unloaded = state.kind === "checking";
  useEffect(() => {
    if (!open || !unloaded) return;
    let current = true;
    void readFolder(handle, false).then((value) => {
      if (current) setState(value);
    });
    return () => { current = false; };
  }, [open, unloaded, handle]);

  const show = () => {
    onToggle(path, !open);
    if (!open) setState({ kind: "checking" });
  };
  const listing = state.kind === "ready" ? state.listing : null;
  const folders = listing?.folders ?? [];
  const files = listing?.files.filter((file) => file.name.toLowerCase().includes(filter)) ?? [];
  const shownFolders = folders.slice(0, visible);
  const shownFiles = files.slice(0, Math.max(0, visible - folders.length));
  return (
    <li className="browser-folder" data-depth={depth} style={{ "--folder": color, "--depth": depth } as CSSProperties}>
      <button className="browser-folder-row" aria-label={handle.name} aria-expanded={open} onClick={show} {...hint(handle.name, open ? "click to close" : "click to open")}>
        <ChevronGlyph className="browser-chevron" />
        {open ? <FolderOpenGlyph className="browser-folder-icon" /> : <FolderGlyph className="browser-folder-icon" />}
        <span className="browser-name">{handle.name}</span>
        <span className="browser-meta num">{listing?.files.length || ""}</span>
      </button>
      {onRemove && (
        <button
          className="browser-remove"
          aria-label={`Remove ${handle.name} from the list`}
          onClick={onRemove}
          {...hint(`Remove ${handle.name} from the list`, "the folder on your computer is untouched")}
        >
          <CloseGlyph />
        </button>
      )}
      {open && (
        <ul className="browser-children">
          {state.kind === "checking" && <li className="browser-empty" role="status">Reading folder</li>}
          {state.kind === "permission" && (
            <li>
              <button className="toolbtn browser-open" onClick={() => void readFolder(handle, true).then(setState)}>
                <FolderOpenGlyph /> Allow folder access
              </button>
            </li>
          )}
          {state.kind === "unavailable" && <li className="browser-empty" role="status">Folder unavailable</li>}
          {shownFolders.map((folder) => {
            const child = `${path}/${folder.name}`;
            return <LocalSoundFolder key={child} {...props} handle={folder} path={child} depth={depth + 1} />;
          })}
          {shownFiles.map((file) => renderFile(file, `${path}/${file.name}`))}
          {listing && folders.length + files.length > visible && (
            <li>
              <button className="toolbtn browser-open" onClick={() => setVisible((n) => n + PAGE_SIZE)}>
                <ChevronGlyph /> Show more
              </button>
            </li>
          )}
          {listing?.truncated && <li className="browser-empty" role="status">First {FOLDER_ENTRY_LIMIT.toLocaleString()} entries</li>}
          {listing && !folders.length && !files.length && <li className="browser-empty">No sounds</li>}
        </ul>
      )}
    </li>
  );
}
