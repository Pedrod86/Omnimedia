import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import type { TofaClient, TofaProfile } from "@/lib/tofa";

export function TofaProfiles({
  client,
  onChoose,
  onSignOut,
}: {
  client: TofaClient;
  onChoose: (profile: TofaProfile) => void;
  onSignOut: () => void;
}) {
  const profiles = useQuery({
    queryKey: ["tofa", "profiles", client],
    queryFn: () => client.profiles(),
    gcTime: 0,
  });
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">Who's watching?</p>
      {profiles.isPending && <Skeleton className="h-10 w-full" />}
      {profiles.isError && (
        <div role="alert" className="space-y-2 text-sm">
          <p>{profiles.error.message}</p>
          <Button variant="outline" onClick={() => void profiles.refetch()}>
            Try again
          </Button>
        </div>
      )}
      {profiles.data?.map((profile) => (
        <Button
          key={profile.id}
          variant="outline"
          className="w-full justify-start"
          onClick={() => onChoose(profile)}
        >
          {profile.name}
          {profile.is_locked && <Lock className="ml-2 h-4 w-4" aria-label="Locked" />}
        </Button>
      ))}
      <Button variant="ghost" size="sm" onClick={onSignOut}>
        Sign out of Tofa
      </Button>
    </div>
  );
}

export function TofaPin({
  client,
  name,
  onUnlocked,
  onSomeoneElse,
}: {
  client: TofaClient;
  name: string;
  onUnlocked: () => void;
  onSomeoneElse: () => void;
}) {
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        setProblem("");
        client.unlock(pin).then(onUnlocked, (error: unknown) => {
          setBusy(false);
          setPin("");
          setProblem(error instanceof Error ? error.message : "That PIN didn't work.");
        });
      }}
    >
      <label className="block space-y-2 text-sm font-medium">
        <span>PIN for {name}</span>
        <Input
          type="password"
          inputMode="numeric"
          autoComplete="off"
          autoFocus
          value={pin}
          onChange={(event) => setPin(event.target.value)}
        />
      </label>
      {problem && (
        <p role="alert" className="text-destructive text-sm">
          {problem}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={busy || !pin}>
          Unlock
        </Button>
        <Button type="button" variant="ghost" onClick={onSomeoneElse}>
          Someone else
        </Button>
      </div>
    </form>
  );
}
