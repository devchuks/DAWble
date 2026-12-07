import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createRoom } from "../collab/session";
import { deviceProjectUpdate } from "../collab/connect";
import { forgetRecent, loadRecent, type RecentRoom } from "../collab/recent";
import { openProjectFile, PROJECT_FILE_ACCEPT } from "../io/openProjectFile";
import "./home.css";
import { HomeBackdrop } from "./HomeBackdrop";
import { HomeMeterBackdrop } from "./HomeMeterBackdrop";
import { HomeSequencer } from "./HomeSequencer";
import { Logo } from "../ui/Logo";
import {
  CloseGlyph,
  ExportGlyph,
  InviteGlyph,
  PlayGlyph,
  PlusGlyph,
  SequencerGlyph,
} from "../ui/icons";

/**
 * Start page: what DAWble is, with screenshots; the demo project; and
 * the ways to start (new project, project file, the project on this device, recent projects).
 */
export function Home() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; at: "top" | "bottom" } | null>(null);
  const [device, setDevice] = useState<Uint8Array | null>(null);
  const [recent, setRecent] = useState<RecentRoom[]>(loadRecent);
  useEffect(() => {
    deviceProjectUpdate().then(setDevice, () => setDevice(null));
  }, []);

  const create = async (content?: Uint8Array) => {
    setBusy(true);
    setError(null);
    try {
      const { roomId } = await createRoom(content);
      location.assign(`/p/${roomId}`);
    } catch (e) {
      setError({ text: e instanceof Error ? e.message : String(e), at: "top" });
      setBusy(false);
    }
  };

  // A backup (Save backup in the studio) opens as a new shared project with its samples.
  const backupInput = useRef<HTMLInputElement>(null);
  const openBackup = async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      location.assign(`/p/${await openProjectFile(file)}`);
    } catch (e) {
      setError({
        text: `${file.name}: ${e instanceof Error ? e.message : String(e)}`,
        at: "bottom",
      });
      setBusy(false);
    }
  };

  const [removing, setRemoving] = useState<string | null>(null);

  return (
    <main className="home">
      <header className="home-top">
        <span className="home-brand">
          <Logo size={30} />
          <span className="home-name">DAWble</span>
        </span>
      </header>
      <section className="home-hero" aria-labelledby="home-title">
        <HomeBackdrop />
        <div className="home-hero-text">
          <h1 id="home-title">Make beats with other people in the same project, from a browser.</h1>
          <p>
            DAWble is a digital audio workstation (DAW) that runs in the browser. Several people can
            edit one beat at the same time, and each of them hears it on their own speakers.
          </p>
          <p>There is nothing to install and no account to create.</p>
          <div className="home-actions">
            <a className="home-button home-button-primary" href="/demo">
              <PlayGlyph />
              Open the demo project
            </a>
            <button
              className="home-button"
              aria-label="New project"
              disabled={busy}
              onClick={() => void create()}
            >
              <PlusGlyph />
              New project
            </button>
          </div>
          {error?.at === "top" && (
            <p className="home-error" role="alert">
              {error.text}
            </p>
          )}
        </div>
        <div className="home-side" id="start">
          <section className="home-start" aria-label="Start">
            <h2>Open</h2>
            <button
              className="home-card"
              aria-label="Open project file"
              disabled={busy}
              onClick={() => backupInput.current?.click()}
            >
              <span className="home-card-icon">
                <ExportGlyph style={{ transform: "scaleY(-1)" }} />
              </span>
              <span className="home-card-text">
                <strong>Open project file</strong>
                <span>A .dawble file, with its samples</span>
              </span>
            </button>
            {device && (
              <>
                <a className="home-card" href="/device">
                  <span className="home-card-icon">
                    <SequencerGlyph />
                  </span>
                  <span className="home-card-text">
                    <strong>Open the project on this device</strong>
                    <span>Saved in this browser</span>
                  </span>
                </a>
                <button
                  className="home-card"
                  aria-label="Share the project on this device"
                  disabled={busy}
                  onClick={() => void create(device)}
                >
                  <span className="home-card-icon">
                    <InviteGlyph />
                  </span>
                  <span className="home-card-text">
                    <strong>Share the project on this device</strong>
                    <span>Copied into a new shared project</span>
                  </span>
                </button>
              </>
            )}
            <input
              ref={backupInput}
              type="file"
              accept={PROJECT_FILE_ACCEPT}
              hidden
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = "";
                if (file) void openBackup(file);
              }}
            />
            {error?.at === "bottom" && (
              <p className="home-error" role="alert">
                {error.text}
              </p>
            )}
          </section>
          <section className="home-recent" aria-label="Recent projects">
            <h2>Recent projects</h2>
            {recent.length ? (
              <ul>
                {recent.map((r) => (
                  <li
                    key={r.roomId}
                    className="home-project"
                    data-removing={removing === r.roomId || undefined}
                  >
                    <a href={`/p/${r.roomId}`}>
                      {r.people.length ? (
                        <span className="home-faces" aria-hidden="true">
                          {r.people.slice(0, 3).map((name, i) => (
                            <span
                              key={i}
                              className="home-face"
                              style={
                                {
                                  "--face": `var(--ch-${(i * 5 + r.roomId.charCodeAt(0)) % 12})`,
                                } as CSSProperties
                              }
                            >
                              {initials(name)}
                            </span>
                          ))}
                        </span>
                      ) : (
                        <Logo size={30} />
                      )}
                      <span className="home-project-text">
                        <strong>
                          {r.name || (r.people.length ? `With ${r.people.join(", ")}` : "Project")}
                        </strong>
                        <span>
                          {r.lastOpened ? `Opened ${formatWhen(r.lastOpened)}` : "Opened earlier"}
                        </span>
                      </span>
                    </a>
                    {removing === r.roomId ? (
                      <span
                        className="home-confirm"
                        role="group"
                        aria-label="Remove this project from the list?"
                      >
                        <span>Opening it again needs the invite link</span>
                        <button
                          className="toolbtn"
                          onClick={() => {
                            forgetRecent(r.roomId);
                            setRecent(loadRecent());
                            setRemoving(null);
                          }}
                        >
                          Remove
                        </button>
                        <button className="toolbtn" onClick={() => setRemoving(null)}>
                          Keep
                        </button>
                      </span>
                    ) : (
                      <button
                        className="toolbtn"
                        data-compact
                        aria-label="Remove from this list"
                        onClick={() => setRemoving(r.roomId)}
                      >
                        <CloseGlyph />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="home-empty">No projects yet</p>
            )}
          </section>
        </div>
      </section>
      <div className="home-below">
        <HomeMeterBackdrop />
        <div className="home-lead-shot">
          <Shot
            src="/home/studio.png"
            alt="DAWble with a song open: the arrangement, sequencer, piano roll and sound browser"
            width={3200}
            height={1920}
            eager
          />
        </div>

        <section
          className="home-section home-try"
          aria-labelledby="home-try-title"
          style={{ "--glow": "var(--ch-2)" } as CSSProperties}
        >
          <div className="home-section-text">
            <h2 id="home-try-title">Sequencer</h2>
            <p>
              This is the Sequencer from the studio with a beat in it. Press Play, then click or
              drag across the steps to change it.
            </p>
          </div>
          <HomeSequencer />
        </section>

        {FEATURES.map((f, i) => (
          <section
            key={f.title}
            className="home-section home-feature"
            data-flip={i % 2 === 1 || undefined}
            aria-labelledby={`home-f${i}`}
            style={{ "--glow": `var(--ch-${GLOWS[i % GLOWS.length]})` } as CSSProperties}
          >
            <div className="home-section-text">
              <h2 id={`home-f${i}`}>{f.title}</h2>
              {f.text.map((t) => (
                <p key={t}>{t}</p>
              ))}
            </div>
            {f.more ? (
              <Gallery pictures={f.more} />
            ) : (
              <Shot src={f.image} alt={f.alt} width={f.width} height={f.height} />
            )}
          </section>
        ))}

        <footer className="home-foot">
          <span>DAWble</span>
          <a href="https://github.com/devchuks/dawble" rel="noopener">
            GitHub
          </a>
        </footer>
      </div>
    </main>
  );
}

/** Each section's background colour, from the channel colours. */
const GLOWS = [4, 0, 3, 1];

interface Picture {
  readonly image: string;
  readonly alt: string;
  readonly width: number;
  readonly height: number;
}
const FEATURES: readonly (Picture & {
  title: string;
  text: readonly string[];
  more?: readonly (Picture & { label: string })[];
})[] = [
  {
    title: "Work on a beat together",
    text: [
      "Send someone the invite link. You see each other's pointers, selections and edits as they happen.",
      "Play together starts the song on both computers at the same moment, so you can talk about the same bar.",
    ],
    image: "/home/together-side-by-side.png",
    alt: "Two producers' screens side by side, playing the same song together with their playheads in step",
    width: 6592,
    height: 2048,
    more: [
      {
        label: "Side by side",
        image: "/home/together-side-by-side.png",
        alt: "Two producers' screens side by side, playing the same song together with their playheads in step",
        width: 6592,
        height: 2048,
      },
      {
        label: "Piano Roll",
        image: "/home/together-piano-roll.png",
        alt: "One producer's screen while the other drags a melody in the Piano Roll: the other person's pointer, held notes and drag preview",
        width: 3200,
        height: 1920,
      },
      {
        label: "Arrangement",
        image: "/home/together-arrangement.png",
        alt: "One producer's screen while the other drags a clip in the Arrangement",
        width: 3200,
        height: 1920,
      },
      {
        label: "Sequencer",
        image: "/home/together-sequencer.png",
        alt: "The other producer's pointer over the hats in the Sequencer",
        width: 3200,
        height: 1920,
      },
      {
        label: "Play together",
        image: "/home/together-play.png",
        alt: "A producer receiving the other's request to play together",
        width: 3200,
        height: 1920,
      },
    ],
  },
  {
    title: "Piano Roll",
    text: [
      "Draw notes and change their length, velocity, pan and fine pitch. Slide and portamento notes glide from one pitch to the next.",
      "Notes from the other channels show faintly behind the one you are editing.",
    ],
    image: "/home/piano-roll.png",
    alt: "The Piano Roll on a lead melody, with the other channels as ghost notes and the velocity lane",
    width: 3200,
    height: 1920,
  },
  {
    title: "Arrangement",
    text: [
      "Place patterns, audio clips and automation on the timeline to build the song.",
      "Export it as a WAV file, as stems, or as MIDI.",
    ],
    image: "/home/arrangement.png",
    alt: "A 32-bar arrangement with pattern clips, audio clips with waveforms and two automation clips",
    width: 3200,
    height: 1920,
  },
  {
    title: "Mixer",
    text: [
      "Send each channel to a mixer track and add EQ, compression, saturation, delay and reverb.",
      "Each effect draws what it is doing while the song plays.",
    ],
    image: "/home/mixer.png",
    alt: "The mixer while a song plays: level displays, faders, and the EQ and delay on the lead track",
    width: 3200,
    height: 1520,
  },
];

/** A screenshot in a frame. Below the first screen it loads only when scrolled near. */
function Shot({
  src,
  alt,
  width,
  height,
  eager,
}: {
  src: string;
  alt: string;
  width: number;
  height: number;
  eager?: boolean;
}) {
  return (
    <figure className="home-shot">
      <img
        src={src}
        alt={alt}
        width={width}
        height={height}
        loading={eager ? "eager" : "lazy"}
        decoding="async"
      />
    </figure>
  );
}

/** Several screenshots of one feature: one shown, buttons to switch. */
function Gallery({ pictures }: { pictures: readonly (Picture & { label: string })[] }) {
  const [shown, setShown] = useState(0);
  const p = pictures[shown]!;
  return (
    <div className="home-gallery">
      <Shot src={p.image} alt={p.alt} width={p.width} height={p.height} />
      <div className="home-gallery-picks" role="group" aria-label="Screenshots">
        {pictures.map((q, i) => (
          <button
            key={q.image}
            className="toolbtn"
            aria-pressed={i === shown}
            onClick={() => setShown(i)}
          >
            {q.label}
          </button>
        ))}
      </div>
    </div>
  );
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => w[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase() || "?";

const when = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
const formatWhen = (ms: number) => when.format(new Date(ms));
