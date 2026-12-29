import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCurrentProfile } from "@/hooks/useCurrentProfile";
import { useDocumentTitle } from "@/hooks/useDocumentTitle";
import {
  checkTofaCode,
  connectTofa,
  listTofaServers,
  newTofaCode,
  readTofaSession,
  TofaClient,
  type TofaCode,
  type TofaProfile,
  type TofaServer,
} from "@/lib/tofa";
import TofaLibraries from "./TofaLibraries";
import { TofaPin, TofaProfiles } from "./TofaProfiles";

/** Servers of the viewer's own, watched inside Omnimedia. Tofa for now. */
export default function MediaServers() {
  useDocumentTitle("Media Servers");
  const { profile } = useCurrentProfile();
  if (!profile) return null;
  return <Tofa key={profile.id} owner={profile.id} />;
}

type Stage = "signed-out" | "profiles" | "pin" | "ready";

function stageOf(owner: string): Stage {
  const session = readTofaSession(owner);
  if (!session) return "signed-out";
  if (!session.profile) return "profiles";
  return new TofaClient(owner).locked() ? "pin" : "ready";
}

function Tofa({ owner }: { owner: string }) {
  const [client] = useState(() => new TofaClient(owner));
  const [stage, setStage] = useState<Stage>(() => stageOf(owner));
  const [notice, setNotice] = useState("");
  const session = readTofaSession(owner);

  function signOut(message = "") {
    client.signOut();
    setNotice(message);
    setStage("signed-out");
  }

  function choose(profile: TofaProfile) {
    client.useProfile(profile);
    setStage(profile.is_locked ? "pin" : "ready");
  }

  if (stage === "ready" && session?.profile) {
    return (
      <TofaLibraries
        key={session.profile.id}
        client={client}
        serverName={session.serverName}
        profile={session.profile}
        onSwitchProfile={() => setStage("profiles")}
        onSignOut={() => signOut()}
        onSignedOut={() => signOut("Your Tofa sign-in has ended. Sign in again.")}
        onLocked={() => setStage("pin")}
      />
    );
  }

  return (
    <div className="mx-auto max-w-xl space-y-6 p-4 sm:p-8">
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Media Servers</h1>
      <section className="border-border space-y-4 rounded-xl border p-5">
        <div className="flex items-center gap-3">
          <span
            aria-hidden="true"
            className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-600 text-lg font-bold text-white"
          >
            T
          </span>
          <div>
            <h2 className="font-semibold">Tofa</h2>
            <p className="text-muted-foreground text-sm">
              {session && stage !== "signed-out" ? session.serverName : "Not signed in"}
            </p>
          </div>
        </div>
        {notice && (
          <p role="status" className="text-sm">
            {notice}
          </p>
        )}
        {stage === "signed-out" ? (
          <SignIn owner={owner} onConnected={() => setStage("profiles")} />
        ) : stage === "pin" && session?.profile ? (
          <TofaPin
            client={client}
            name={session.profile.name}
            onUnlocked={() => setStage("ready")}
            onSomeoneElse={() => setStage("profiles")}
          />
        ) : (
          <TofaProfiles client={client} onChoose={choose} onSignOut={() => signOut()} />
        )}
      </section>
    </div>
  );
}

function SignIn({ owner, onConnected }: { owner: string; onConnected: () => void }) {
  const [code, setCode] = useState<TofaCode | null>(null);
  const [servers, setServers] = useState<{ list: TofaServer[]; token: string } | null>(null);
  const [status, setStatus] = useState("");
  const [problem, setProblem] = useState("");
  // Leaving the page, or asking for a new code, ends the wait for the old one.
  const attempt = useRef(0);
  useEffect(
    () => () => {
      attempt.current += 1;
    },
    [],
  );

  function fail(error: unknown) {
    setStatus("");
    setProblem(error instanceof Error ? error.message : "Tofa sign-in didn't work.");
  }

  async function connect(server: TofaServer, token: string) {
    setServers(null);
    setProblem("");
    setStatus(`Connecting to ${server.name || "your server"}…`);
    try {
      await connectTofa(owner, server, token);
      onConnected();
    } catch (error) {
      fail(error);
    }
  }

  async function start() {
    const mine = ++attempt.current;
    setProblem("");
    setServers(null);
    setCode(null);
    setStatus("Asking Tofa for a code…");
    try {
      const next = await newTofaCode();
      if (mine !== attempt.current) return;
      setCode(next);
      setStatus("Waiting for you to approve it…");
      const until = Date.now() + next.expires_in * 1000;
      let token: string | null = null;
      while (!token && Date.now() < until) {
        await new Promise((done) => setTimeout(done, Math.max(5, next.interval) * 1000));
        if (mine !== attempt.current) return;
        token = await checkTofaCode(next);
      }
      if (mine !== attempt.current) return;
      setCode(null);
      if (!token) {
        setStatus("The code expired. Get a new one.");
        return;
      }
      setStatus("Finding your Tofa servers…");
      const list = await listTofaServers(token);
      if (mine !== attempt.current) return;
      if (list.length === 0) throw new Error("This Tofa account has no servers it can use.");
      if (list.length === 1) await connect(list[0]!, token);
      else {
        setStatus("");
        setServers({ list, token });
      }
    } catch (error) {
      if (mine === attempt.current) fail(error);
    }
  }

  const link = code?.verification_uri.replace(/^https?:\/\//, "").replace(/\/$/, "");
  return (
    <div className="space-y-4">
      <p className="text-muted-foreground text-sm">
        Watch your own Tofa server here. Sign in with a code: Omnimedia never sees your Tofa
        password, and the sign-in stays in this browser.
      </p>
      {code && (
        <div className="space-y-2">
          <p className="text-3xl font-bold tracking-widest">{code.user_code}</p>
          <p className="text-sm">
            Enter it at{" "}
            <a
              href={code.verification_uri}
              target="_blank"
              rel="noreferrer noopener"
              className="text-primary font-medium underline"
            >
              {link}
            </a>
          </p>
        </div>
      )}
      {servers && (
        <div className="space-y-2">
          <p className="text-sm font-medium">Which server?</p>
          {servers.list.map((server) => (
            <Button
              key={server.id}
              variant="outline"
              className="w-full justify-start"
              onClick={() => void connect(server, servers.token)}
            >
              {server.name || "Tofa"}
            </Button>
          ))}
        </div>
      )}
      {status && (
        <p role="status" className="text-muted-foreground flex items-center gap-2 text-sm">
          {status.endsWith("…") && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {status}
        </p>
      )}
      {problem && (
        <p role="alert" className="text-destructive text-sm">
          {problem}
        </p>
      )}
      <Button onClick={() => void start()}>{code ? "Get a new code" : "Sign in to Tofa"}</Button>
    </div>
  );
}
