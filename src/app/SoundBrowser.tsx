/**
 * The sound browser (FL Studio's Browser), on the left and collapsible like the pattern list:
 * - Project: the samples this project uses;
 * - Starter kit: one-shots made from DAWble's own instruments;
 * - a folder from your computer (Chrome's folder access), or files you add (iPad, Safari).
 * Each is a folder you open and close (all closed at first; the ones you open, and where the list
 * was scrolled, are remembered in this browser), with folders nested inside (the kit by kind of sound, your
 * folder as it is on disk), each in its own colour. Click a sound to hear it (only you hear it;
 * nothing is written): its waveform shows at the bottom with the playhead, and stays after the sound
 * ends (play it again from there, or close it). Drag it onto a channel
 * to load it, below the channels for a new Sampler channel, or into the Arrangement. A file is
 * added to the project only when it is dropped somewhere.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { SAMPLE_MAX_BYTES } from "../../shared/audioFile";
import type { SampleEntry } from "../../shared/model";
import type { Commands } from "../../shared/commands";
import { engine } from "../audio/engine";
import { decodeAudio, samples } from "../samples/browser";
import { offerFile, SAMPLE_DRAG_TYPE } from "../samples/import";
import { kitGroup, starterKit } from "../samples/starterKit";
import { measureWaveformAsync } from "../samples/peaks";
import { forgetSoundFolder, savedSoundFolders, saveSoundFolder, type SoundDirectory, type SoundFolder } from "../samples/folders";
import { buildTree, isOpen, type TreeFolder } from "./browserTree";
import { LocalSoundFolder } from "./LocalSoundFolder";
import { announce, hint } from "../ui/hint";
import { SampleError } from "../samples/store";
import { ChevronGlyph, CloseGlyph, DeleteGlyph, FolderGlyph, FolderOpenGlyph, HideGlyph, PlayGlyph, PlusGlyph, SoundGlyph, StopGlyph } from "../ui/icons";
import { Menu } from "../ui/Menu";

type PickerWindow = Window & { showDirectoryPicker?: () => Promise<SoundDirectory> };

const seconds = (ms: number) => (ms >= 10_000 ? `${Math.round(ms / 1000)} s` : `${(ms / 1000).toFixed(1)} s`);
const kb = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** Folder colours: the kit's by kind of sound, the others from the channel palette. */
const KIT_COLORS: Readonly<Record<string, number>> = { Kicks: 0, "Claps and snares": 1, Hats: 2, "808s": 3, Keys: 4, Synths: 7, Other: 11 };
const colorVar = (n: number) => `var(--ch-${((n % 12) + 12) % 12})`;

/** One folder row and, when open, what is inside it, indented one step deeper. */
function Folder<T>(props: {
  folder: TreeFolder<T>;
  color: string;
  /** Colour of a folder inside this one (its index among them); default: this folder's. */
  childColor?: (name: string, index: number) => string;
  chosen: ReadonlyMap<string, boolean>;
  searching: boolean;
  openDepth: number;
  onToggle: (key: string, open: boolean) => void;
  file: (item: T, name: string, key: string) => ReactNode;
  /** Shown inside an open folder with nothing in it. */
  empty?: ReactNode;
  label?: string;
}) {
  const { folder, chosen, searching, openDepth } = props;
  const open = isOpen(chosen, folder, searching, openDepth);
  return (
    <li className="browser-folder" data-depth={folder.depth} style={{ "--folder": props.color, "--depth": folder.depth } as CSSProperties}>
      <button
        className="browser-folder-row"
        aria-expanded={open}
        aria-label={props.label}
        onClick={() => props.onToggle(folder.key, !open)}
        {...hint(`${folder.name} · ${folder.count} sound${folder.count === 1 ? "" : "s"}`, open ? "click to close" : "click to open")}
      >
        <ChevronGlyph className="browser-chevron" />
        {open ? <FolderOpenGlyph className="browser-folder-icon" /> : <FolderGlyph className="browser-folder-icon" />}
        <span className="browser-name">{folder.name}</span>
        <span className="browser-meta num">{folder.count || ""}</span>
      </button>
      {open && (
        <ul className="browser-children">
          {folder.folders.map((f, i) => (
            <Folder key={f.key} {...props} label={undefined} empty={undefined} folder={f} color={props.childColor?.(f.name, i) ?? props.color} childColor={undefined} />
          ))}
          {folder.files.map((f) => props.file(f.item, f.name, f.key))}
          {!folder.count && props.empty}
        </ul>
      )}
    </li>
  );
}

/** The previewed sound's waveform with a playhead moving across it while it plays. */
/** The previewed sound's waveform; the playhead shows while it plays. */
function PreviewWave({ peaks, seconds, startedAt, playing }: { peaks: Float32Array; seconds: number; startedAt: number; playing: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    let frame = 0;
    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = Math.round(c.clientWidth * dpr);
      const h = Math.round(c.clientHeight * dpr);
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      const ctx = c.getContext("2d")!;
      const css = getComputedStyle(c);
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = css.getPropertyValue("--wave-fill").trim();
      const per = peaks.length / w;
      for (let x = 0; x < w; x++) {
        let p = 0;
        for (let i = Math.floor(x * per); i < Math.min(peaks.length, Math.floor((x + 1) * per) + 1); i++) p = Math.max(p, peaks[i]!);
        const bar = Math.max(1, p * h);
        ctx.fillRect(x, (h - bar) / 2, 1, bar);
      }
      if (!playing) return;
      const at = Math.min(1, (performance.now() - startedAt) / 1000 / seconds);
      ctx.fillStyle = css.getPropertyValue("--signal-now").trim();
      ctx.fillRect(Math.round(at * w), 0, Math.max(1, Math.round(dpr)), h);
      if (at < 1) frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [peaks, seconds, startedAt, playing]);
  return <canvas ref={canvas} className="browser-wave" aria-hidden="true" />;
}

interface Props {
  collapsed: boolean;
  onCollapsed: (collapsed: boolean) => void;
  projectSamples: readonly SampleEntry[];
  onRemoveSample: Commands["removeSample"];
}

type SampleDeletion = { sample: SampleEntry; channels: number; clips: number };

function DeleteSoundDialog({ deleting, onCancel, onDelete }: {
  deleting: SampleDeletion; onCancel: () => void; onDelete: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => { ref.current?.showModal(); }, []);
  return createPortal(
    <dialog ref={ref} className="studio-modal" aria-label="Delete sound" onCancel={onCancel} onKeyDown={(e) => e.stopPropagation()}>
      <div className="dialog">
        <h1>Delete sound</h1>
        <p className="dialog-note">
          {deleting.sample.info.name} is used by {deleting.channels} {deleting.channels === 1 ? "channel" : "channels"} and {deleting.clips} {deleting.clips === 1 ? "clip" : "clips"}.
        </p>
        <p className="dialog-note">Deleting it clears it from those channels and removes those clips.</p>
        <div className="dialog-actions">
          <button className="toolbtn" autoFocus onClick={onCancel}><CloseGlyph /> Cancel</button>
          <button className="toolbtn" onClick={onDelete}><DeleteGlyph /> Delete</button>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}

/** The preview's volume (0–1), remembered per browser (effects cross-check change 13). */
const VOLUME_KEY = "dawble:browser:previewVolume";
function readVolume(): number {
  try {
    const v = Number(localStorage.getItem(VOLUME_KEY));
    return Number.isFinite(v) && v > 0 && v <= 1 ? v : 0.7;
  } catch {
    return 0.7;
  }
}

/** A tempo in a file's name ("Loop 140 bpm.wav", "drums_92BPM"), shown beside it, else null. */
export const bpmInName = (name: string): number | null => {
  const m = /(?:^|[^0-9])(\d{2,3})\s*_?bpm/i.exec(name);
  const bpm = m ? Number(m[1]) : NaN;
  return bpm >= 40 && bpm <= 300 ? bpm : null;
};

/** Which folders you opened or closed, and the list's scroll position: per browser, as FL's browser keeps them. */
const FOLDERS_KEY = "dawble:browser:folders";
/** Every folder starts closed (no depth is open by default). */
const ALL_CLOSED = -1;
const SCROLL_KEY = "dawble:browser:scroll";
function readFolders(): ReadonlyMap<string, boolean> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(FOLDERS_KEY) ?? "[]");
    if (!Array.isArray(v)) return new Map();
    return new Map(v.filter((e): e is [string, boolean] => Array.isArray(e) && typeof e[0] === "string" && typeof e[1] === "boolean").slice(0, 500));
  } catch {
    return new Map();
  }
}
const store = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage unavailable: not remembered.
  }
};

export function SoundBrowser({ collapsed, onCollapsed, projectSamples, onRemoveSample }: Props) {
  const [kit, setKit] = useState<File[] | null>(null);
  const [folders, setFolders] = useState<SoundFolder[]>([]);
  const [addedFiles, setAddedFiles] = useState<File[]>([]);
  const [filter, setFilter] = useState("");
  const [playing, setPlaying] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ sample: SampleEntry; x: number; y: number } | null>(null);
  const [deleting, setDeleting] = useState<SampleDeletion | null>(null);
  /** The last sound previewed: shown at the bottom until closed. */
  const [wave, setWave] = useState<{ key: string; name: string; audio: AudioBuffer | File; peaks: Float32Array | null; seconds: number; startedAt: number } | null>(null);
  /** Folders you opened or closed (by key); the rest are closed (isOpen). */
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(readFolders);
  const toggle = (key: string, open: boolean) =>
    setChosen((m) => {
      const next = new Map(m).set(key, open);
      store(FOLDERS_KEY, JSON.stringify([...next]));
      return next;
    });
  const list = useRef<HTMLDivElement>(null);
  // Back to where the list was scrolled, once the kit is listed (the list is rebuilt each time the browser opens).
  useEffect(() => {
    if (collapsed || !kit || !list.current) return;
    try {
      list.current.scrollTop = Number(localStorage.getItem(SCROLL_KEY)) || 0;
    } catch {
      // Storage unavailable: starts at the top.
    }
  }, [collapsed, kit]);
  const stop = useRef<(() => void) | null>(null);
  const previewRequest = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!collapsed && !kit) void starterKit().then(setKit);
  }, [collapsed, kit]);
  useEffect(() => {
    let mounted = true;
    void savedSoundFolders().then((stored) => {
      if (mounted) setFolders((current) => [...new Map([...stored, ...current].map((folder) => [folder.id, folder])).values()]);
    }).catch(() => undefined);
    return () => { mounted = false; };
  }, []);
  useEffect(() => () => {
    previewRequest.current++;
    stop.current?.();
  }, []);

  const match = (name: string) => !filter || name.toLowerCase().includes(filter.trim().toLowerCase());

  const preview = async (key: string, name: string, load: () => Promise<AudioBuffer | File | null>) => {
    if (playing === key) {
      stopPreview();
      return;
    }
    stopPreview();
    const request = previewRequest.current;
    const audio = await load();
    if (!audio || request !== previewRequest.current) return;
    const decoded = audio instanceof AudioBuffer;
    setWave({ key, name, audio, peaks: null, seconds: decoded ? audio.duration : 0, startedAt: performance.now() });
    // The waveform is measured in slices, so a long file doesn't stall playback (finding 11).
    if (decoded)
      void measureWaveformAsync(audio, false).then(({ peaks }) => setWave((w) => (w && w.key === key && w.audio === audio ? { ...w, peaks } : w)));
    await play(key, audio);
  };
  const play = async (key: string, audio: AudioBuffer | File) => {
    stopPreview();
    const request = previewRequest.current;
    setPlaying(key);
    setWave((w) => (w && w.key === key ? { ...w, startedAt: performance.now() } : w));
    const ended = () => {
      if (request === previewRequest.current) setPlaying(null);
    };
    if (audio instanceof File) {
      const url = URL.createObjectURL(audio);
      const player = new Audio(url);
      player.volume = volume.current;
      const close = () => {
        player.onended = player.onloadedmetadata = null;
        player.pause();
        player.removeAttribute("src");
        player.load();
        URL.revokeObjectURL(url);
      };
      stop.current = close;
      player.onended = () => { close(); ended(); };
      player.onloadedmetadata = () => setWave((w) => w?.key === key ? { ...w, seconds: player.duration } : w);
      try {
        await player.play();
      } catch {
        if (request !== previewRequest.current) return;
        close();
        ended();
        announce({ text: `${audio.name}: couldn't play the file` });
      }
    } else {
      const close = await engine.preview(audio, ended, volume.current);
      if (request === previewRequest.current) stop.current = close;
      else close();
    }
  };
  /** The preview's volume (0–1), from the slider in the preview bar. */
  const volume = useRef(readVolume());
  const stopPreview = () => {
    previewRequest.current++;
    stop.current?.();
    stop.current = null;
    setPlaying(null);
  };
  const removeSound = (sample: SampleEntry, confirmed?: SampleDeletion) => {
    const result = onRemoveSample(sample.id, confirmed);
    if (result && !result.removed && (result.clips || result.channels)) {
      setDeleting({ sample, channels: result.channels, clips: result.clips });
      return;
    }
    setDeleting(null);
    if (!result?.removed) return;
    if (playing === sample.id) stopPreview();
    if (wave?.key === sample.id) setWave(null);
    announce({ text: `Deleted ${sample.info.name}` });
  };
  const previewFile = (key: string, name: string, source: File | FileSystemFileHandle) =>
    preview(key, name, async () => {
      let file: File | undefined;
      try {
        file = source instanceof File ? source : await source.getFile();
        if (file.size > SAMPLE_MAX_BYTES) return file;
        return (await decodeAudio(new Uint8Array(await file.arrayBuffer()))) as AudioBuffer;
      } catch (error) {
        if (file && error instanceof SampleError && error.message === "Audio over 10 minutes") return file;
        announce({ text: `${name}: couldn't play the file` });
        return null;
      }
    });

  const picker = (window as PickerWindow).showDirectoryPicker;
  const openFolder = async () => {
    if (!picker) {
      fileInput.current?.click();
      return;
    }
    try {
      const handle = await picker.call(window);
      for (const folder of folders) {
        if (await folder.handle.isSameEntry(handle)) return;
      }
      const folder = { id: crypto.randomUUID(), handle };
      setFolders((current) => [...current, folder]);
      try {
        await saveSoundFolder(folder);
      } catch {
        announce({ text: "Folder added for this session" });
      }
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) announce({ text: "Couldn't open the folder" });
    }
  };

  const kitRows = useMemo(() => (kit ?? []).filter((f) => match(f.name)), [kit, filter]); // eslint-disable-line react-hooks/exhaustive-deps
  const addedRows = useMemo(() => addedFiles.filter((f) => match(f.name)), [addedFiles, filter]); // eslint-disable-line react-hooks/exhaustive-deps
  const projectRows = projectSamples.filter((s) => match(s.info.name));
  const searching = filter.trim() !== "";
  const projectTree = useMemo(() => buildTree("Project", "project", projectRows, (s) => s.info.name), [projectRows]);
  const kitTree = useMemo(() => buildTree("Starter kit", "kit", kitRows, (f) => `${kitGroup(f.name)}/${f.name}`), [kitRows]);
  const addedTree = useMemo(() => buildTree("Added files", "files", addedRows, (f) => f.name), [addedRows]);

  if (collapsed)
    return (
      <nav className="browser-strip" aria-label="Browser">
        <button className="toolbtn" onClick={() => onCollapsed(false)} {...hint("Browser", "click to show the sound browser")}>
          Browser
        </button>
      </nav>
    );

  const fileRow = (key: string, label: string, source: File | FileSystemFileHandle) => (
    <li key={key}>
      <button
        className="browser-row"
        draggable
        aria-pressed={playing === key}
        onClick={() => void previewFile(key, label, source)}
        onDragStart={(e: DragEvent) => {
          stopPreview();
          offerFile(e.dataTransfer, source);
        }}
        {...hint(label, "click to hear it · ↑ ↓ to hear the next · drag onto a channel, below the channels, or into the Arrangement")}
      >
        <SoundGlyph className="browser-sound-icon" />
        <span className="browser-name">{label}</span>
        {bpmInName(label) !== null && <span className="browser-meta num">{bpmInName(label)} BPM</span>}
        {source instanceof File && <span className="browser-meta num">{kb(source.size)}</span>}
      </button>
    </li>
  );

  return (
    <nav className="panel browser" aria-label="Browser">
      <div className="panel-head">
        <h2>Browser</h2>
        <span className="panel-spacer" />
        <button
          className="toolbtn"
          data-compact
          aria-label="Hide"
          onClick={() => {
            // Its Stop button folds away with it, so a playing preview stops (finding 56).
            stopPreview();
            onCollapsed(true);
          }}
          {...hint("Hide the browser", "it folds into a strip at the left edge")}
        >
          <HideGlyph style={{ transform: "scaleX(-1)" }} />
        </button>
      </div>
      <input
        className="browser-search"
        type="search"
        aria-label="Search sounds"
        placeholder="Search"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        onKeyDown={(e) => e.stopPropagation()}
      />
      <div
        className="browser-list"
        ref={list}
        onScroll={(e) => store(SCROLL_KEY, String(Math.round(e.currentTarget.scrollTop)))}
        onKeyDown={(e) => {
          // ↑ ↓ on a sound: the next or previous sound, played at once (FL's browser auditioning).
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          const rows = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button.browser-row")];
          const at = rows.indexOf(document.activeElement as HTMLButtonElement);
          if (at < 0) return;
          const next = rows[at + (e.key === "ArrowDown" ? 1 : -1)];
          if (!next) return;
          e.preventDefault();
          e.stopPropagation();
          next.focus();
          next.scrollIntoView({ block: "nearest" });
          next.click();
        }}
      >
        <section aria-label="Project samples">
          <ul className="browser-tree">
            <Folder
              folder={projectTree}
              color={colorVar(6)}
              chosen={chosen}
              searching={searching}
              openDepth={ALL_CLOSED}
              onToggle={toggle}
              file={(s, name, key) => (
                <li key={key}>
                  <button
                    className="browser-row"
                    draggable
                    aria-pressed={playing === s.id}
                    onClick={() => void preview(s.id, s.info.name, async () => (await samples.load(s.id)) as AudioBuffer | null)}
                    onKeyDown={(e) => {
                      if (e.key !== "Delete") return;
                      e.preventDefault();
                      e.stopPropagation();
                      removeSound(s);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setMenu({ sample: s, x: e.clientX, y: e.clientY });
                    }}
                    onDragStart={(e: DragEvent) => {
                      stopPreview();
                      e.dataTransfer.setData(SAMPLE_DRAG_TYPE, JSON.stringify(s));
                      e.dataTransfer.effectAllowed = "copy";
                    }}
                    {...hint(s.info.name, "click to hear it · drag to use it · Delete removes it from the project")}
                  >
                    <SoundGlyph className="browser-sound-icon" />
                    <span className="browser-name">{name}</span>
                    <span className="browser-meta num">{seconds(s.info.ms)}</span>
                  </button>
                </li>
              )}
              empty={<li className="browser-empty">Samples you use appear here</li>}
            />
          </ul>
        </section>
        <section aria-label="Starter kit">
          <ul className="browser-tree">
            <Folder
              folder={kitTree}
              color={colorVar(0)}
              childColor={(name) => colorVar(KIT_COLORS[name] ?? 11)}
              chosen={chosen}
              searching={searching}
              openDepth={ALL_CLOSED}
              onToggle={toggle}
              file={(f, name, key) => fileRow(key, name.replace(/\.wav$/, ""), f)}
            />
          </ul>
        </section>
        <section aria-label="Your sounds">
          <ul className="browser-tree">
            {folders.map((folder, i) => (
              <LocalSoundFolder
                key={folder.id}
                handle={folder.handle}
                path={`dir/${folder.id}`}
                depth={0}
                color={colorVar(5 + i * 5)}
                filter={filter.trim().toLowerCase()}
                chosen={chosen}
                onToggle={toggle}
                renderFile={(file, path) => fileRow(path, file.name, file)}
                onRemove={() => {
                  setFolders((list) => list.filter((f) => f.id !== folder.id));
                  void forgetSoundFolder(folder.id).catch(() => undefined);
                }}
              />
            ))}
            {addedFiles.length > 0 && (
              <Folder
                folder={addedTree}
                color={colorVar(5)}
                chosen={chosen}
                searching={searching}
                openDepth={ALL_CLOSED}
                onToggle={toggle}
                file={(file, name, key) => fileRow(key, name, file)}
              />
            )}
          </ul>
          <button
            className="toolbtn browser-open"
            onClick={() => void openFolder()}
            {...hint(picker ? "Open a folder of samples" : "Add files", picker ? "open each folder to list its sounds" : "added files are available until you reload")}
          >
            <PlusGlyph />
            {picker ? "Open folder" : "Add files"}
          </button>
          <input
            ref={fileInput}
            type="file"
            multiple
            accept="audio/*,.wav,.mp3,.ogg,.flac,.aif,.aiff"
            hidden
            onChange={(e) => {
              const files = [...(e.currentTarget.files ?? [])];
              e.currentTarget.value = "";
              setAddedFiles((current) => [...current, ...files]);
            }}
          />
        </section>
      </div>
      {menu && <Menu
        x={menu.x}
        y={menu.y}
        onClose={() => setMenu(null)}
        items={[{ label: "Delete", glyph: <DeleteGlyph />, run: () => removeSound(menu.sample) }]}
      />}
      {deleting && <DeleteSoundDialog
        deleting={deleting}
        onCancel={() => setDeleting(null)}
        onDelete={() => removeSound(deleting.sample, deleting)}
      />}
      {wave && (
        <div className="browser-preview" role="status">
          <span className="browser-name">{wave.name}</span>
          <input
            className="browser-volume"
            type="range"
            min={0.05}
            max={1}
            step={0.05}
            defaultValue={volume.current}
            aria-label="Preview volume"
            onChange={(e) => {
              volume.current = Number(e.currentTarget.value);
              try {
                localStorage.setItem(VOLUME_KEY, String(volume.current));
              } catch {
                // Storage unavailable: kept for this visit only.
              }
            }}
            {...hint("Preview volume", "how loud sounds play when you click them in the browser")}
          />
          <span className="browser-preview-buttons">
            {playing === wave.key ? (
              <button className="toolbtn" data-compact aria-label="Stop preview" onClick={stopPreview}>
                <StopGlyph />
              </button>
            ) : (
              <button className="toolbtn" data-compact aria-label="Play preview" onClick={() => void play(wave.key, wave.audio)}>
                <PlayGlyph />
              </button>
            )}
            <button
              className="toolbtn"
              data-compact
              aria-label="Close preview"
              onClick={() => {
                stopPreview();
                setWave(null);
              }}
            >
              <CloseGlyph />
            </button>
          </span>
          {wave.peaks ? <PreviewWave peaks={wave.peaks} seconds={wave.seconds} startedAt={wave.startedAt} playing={playing === wave.key} /> : (
            <span className="browser-meta num">{Number.isFinite(wave.seconds) && wave.seconds > 0 ? seconds(wave.seconds * 1000) : ""}</span>
          )}
        </div>
      )}
    </nav>
  );
}
