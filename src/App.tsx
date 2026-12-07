/**
 * Routes: "/" home, "/p/<room>" a shared project, "/device" the project saved only on this
 * device (from M0), "/demo" this browser's copy of the demo project.
 */
import { useEffect, useState } from "react";
import { openDemoProject, openDeviceProject, openRoom, type Project } from "./collab/connect";
import { isRoomId, SessionError } from "./collab/session";
import { loadIdentity, type Identity } from "./collab/identity";
import { Studio } from "./app/Studio";
import { Home } from "./app/Home";
import { IdentityDialog } from "./app/IdentityDialog";
import { DemoGuide } from "./app/DemoGuide";
import { loadDemoContent } from "./io/demo";

export function App() {
  const path = location.pathname;
  const room = path.match(/^\/p\/([^/]+)\/?$/)?.[1];
  if (room) return isRoomId(room) ? <RoomPage roomId={room} /> : <Message text="This link is not a DAWble project link." />;
  if (path === "/device") return <DevicePage />;
  if (path === "/demo") return <DemoPage />;
  return <Home />;
}

function RoomPage({ roomId }: { roomId: string }) {
  const [identity, setIdentity] = useState<Identity | null>(loadIdentity);
  const [project, setProject] = useState<Project | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!identity) return;
    openRoom(roomId, identity).then(setProject, (e: unknown) =>
      setError(e instanceof SessionError || e instanceof Error ? e.message : String(e)),
    );
  }, [roomId, identity]);
  if (!identity) return <IdentityDialog onDone={setIdentity} />;
  if (error) return <Message text={error} home />;
  if (!project) return <Message text="Opening project…" />;
  return <Studio project={project} identity={identity} onIdentity={setIdentity} />;
}

function DevicePage() {
  const [project, setProject] = useState<Project | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    openDeviceProject().then(setProject, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  if (error)
    return <Message text={`Could not open the project saved on this device: ${error}. Check that this browser allows site storage, then reload.`} home />;
  if (!project) return <Message text="Opening project…" />;
  return <Studio project={project} />;
}

function DemoPage() {
  const [project, setProject] = useState<Project | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    openDemoProject(loadDemoContent).then(setProject, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  if (error) return <Message text={`Could not open the demo project: ${error}. Check the connection, then reload.`} home />;
  if (!project) return <Message text="Opening the demo project…" />;
  return (
    <>
      <Studio project={project} startMode="song" />
      <DemoGuide project={project} />
    </>
  );
}

function Message({ text, home }: { text: string; home?: boolean }) {
  return (
    <main className="placeholder" role="status">
      <p>{text}</p>
      {home && <a href="/">Home</a>}
    </main>
  );
}
