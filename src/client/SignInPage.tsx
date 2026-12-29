import { useEffect, useRef, useState } from "react";
import { Navigate, useLocation, useSearchParams } from "react-router";

import { Field } from "./Field";
import { FullPageStatus } from "./FullPageStatus";
import { SignInFailureNotice } from "./SignInFailureNotice";
import { authClient } from "./auth";
import { markBrowserSignInCompleted } from "./browser-telemetry";
import {
  pendingSignInKey,
  useCodeRequest,
  type CodeRequest,
} from "./code-request";
import { useIdentity, useIdentityNavigate } from "./identity";
import type { SessionUser } from "./identity-scope";
import { browserDraftStores, type ProposalArrival } from "./proposal-arrival";
import {
  cancelProposalReturn,
  confirmProposalReturn,
  findProposalReturn,
} from "./proposal-drafts";
import { useSecondsUntil } from "./retry-wait";
import {
  attemptAuthentication,
  codeVerificationFailure,
  signInCodeDigits,
  type SignInFailure,
} from "./sign-in-failure";
import {
  historyEntryOwner,
  leaveForSignIn,
  returnAfterSignIn,
  safeReturnTo,
  sessionEndedUnexpectedly,
} from "./sign-in-return";

export function LeaveForSignIn() {
  const { signedOutByChoice } = useIdentity();
  const navigate = useIdentityNavigate();
  const { pathname, search } = useLocation();
  // Leaving replaces the entry, so its owner is read once, before the effect,
  // which StrictMode runs twice.
  const [owner] = useState(() => historyEntryOwner(window.history));
  useEffect(() => {
    navigate(
      leaveForSignIn(
        window.sessionStorage,
        owner,
        `${pathname}${search}`,
        signedOutByChoice ? "signed-out" : "session-ended",
      ),
      { replace: true },
    );
  }, [navigate, owner, pathname, search, signedOutByChoice]);
  return <FullPageStatus label="Opening sign-in" />;
}

export function SignInRoute({ user }: { user: SessionUser | null }) {
  const [searchParams] = useSearchParams();
  if (!user) return <SignInPage />;
  const returnId = searchParams.get("proposal");
  const verified = findProposalReturn(browserDraftStores(), returnId)?.verified;
  return (
    <Navigate
      to={returnAfterSignIn(
        window.sessionStorage,
        searchParams.get("returnTo"),
        user.id,
      )}
      replace
      state={verified ? ({ returnId } satisfies ProposalArrival) : undefined}
    />
  );
}

function useCodeVerification(
  returnTo: string,
  onAccepted: (user: SessionUser) => void,
) {
  const { confirmSignedIn } = useIdentity();
  const [code, setCode] = useState("");
  const [failure, setFailure] = useState<SignInFailure>();
  const [verifying, setVerifying] = useState(false);
  const wait = useSecondsUntil(failure?.retryAt);
  const codeAccepted = useRef(false);

  function fail(next: SignInFailure) {
    setFailure(next);
    setVerifying(false);
  }

  function finishSignIn(user: SessionUser) {
    if (codeAccepted.current) return;
    codeAccepted.current = true;
    onAccepted(user);
    markBrowserSignInCompleted();
    window.sessionStorage.removeItem(pendingSignInKey(returnTo));
  }

  async function verify(email: string) {
    setVerifying(true);
    setFailure(undefined);
    if (!codeAccepted.current) {
      const result = await attemptAuthentication(async () => {
        const reply = await authClient.signIn.emailOtp({ email, otp: code });
        // The auth client reads the session again by itself after this reply,
        // and the signed-in app then replaces the page.
        if (reply.data) finishSignIn(reply.data.user);
        return reply;
      });
      if (!result.ok) {
        // A lost reply may still have signed this browser in.
        if (
          result.connectionLost &&
          (await confirmSignedIn(email, finishSignIn))
        ) {
          return;
        }
        const refused = codeVerificationFailure(result, Date.now());
        if (!result.connectionLost && refused.retryAt === undefined) {
          setCode("");
        }
        fail(refused);
        return;
      }
    }
    // The page stays busy until the signed-in app replaces it.
    if (await confirmSignedIn(email, finishSignIn)) return;
    fail({
      message:
        "Your code worked, but we couldn’t open OpenBoard. Check your connection and try again.",
    });
  }

  return {
    code,
    enterCode: (value: string) => setCode(signInCodeDigits(value)),
    failure,
    /** A new code does not lift a limit, so a running wait stays visible. */
    restart: ({ keepWait }: { keepWait: boolean }) => {
      codeAccepted.current = false;
      setCode("");
      setFailure((current) =>
        keepWait && current?.retryAt ? current : undefined,
      );
    },
    verify,
    verifying,
    wait,
  };
}

function signInLabels(
  returnTo: string,
  submitsProposal = false,
): { purpose: string; submit: string } {
  if (/^\/(speaker-)?invitations\//.test(returnTo)) {
    return { purpose: "Invitation access", submit: "Continue to invitation" };
  }
  if (/^\/events\/[^/]+\/cfp$/.test(returnTo)) {
    return {
      purpose: "Proposal access",
      submit: submitsProposal
        ? "Verify and submit proposal"
        : "Return to proposal",
    };
  }
  return { purpose: "Sign in", submit: "Open my board" };
}

/** A proposal waiting for this code names its own address and draft. */
function useProposalReturn(returnTo: string) {
  const [searchParams] = useSearchParams();
  const navigate = useIdentityNavigate();
  const returnId = searchParams.get("proposal");
  const [waiting] = useState(() =>
    findProposalReturn(browserDraftStores(), returnId),
  );
  return {
    confirm: (user: SessionUser) =>
      confirmProposalReturn(browserDraftStores(), returnId, user),
    leave: (draftId: string) => {
      cancelProposalReturn(browserDraftStores());
      navigate(returnTo, {
        replace: true,
        state: { draftId } satisfies ProposalArrival,
      });
    },
    waiting,
  };
}

function SignInPage() {
  const [searchParams] = useSearchParams();
  const returnTo = safeReturnTo(searchParams.get("returnTo"));
  const proposal = useProposalReturn(returnTo);
  const labels = signInLabels(returnTo, proposal.waiting?.unchanged);
  const [privatePageWaits] = useState(() =>
    sessionEndedUnexpectedly(window.sessionStorage),
  );
  // An address with its own return, such as an invitation, wins over that page.
  const sessionEnded = privatePageWaits && !searchParams.has("returnTo");
  const [pendingEmail] = useState(
    () =>
      proposal.waiting?.email ??
      window.sessionStorage.getItem(pendingSignInKey(returnTo)),
  );
  const [email, setEmail] = useState(
    pendingEmail ?? searchParams.get("email") ?? "",
  );
  const [step, setStep] = useState<"email" | "code">(
    pendingEmail ? "code" : "email",
  );
  const [devCode, setDevCode] = useState<string>();
  const request = useCodeRequest(proposal.waiting ? undefined : returnTo);
  const verification = useCodeVerification(returnTo, proposal.confirm);

  useEffect(() => {
    if (!pendingEmail || !import.meta.env.DEV) return;
    void fetchCapturedAuthCode(pendingEmail).then(setDevCode);
  }, [pendingEmail]);

  async function sendCode() {
    if (!(await request.send(email))) return;
    verification.restart({ keepWait: true });
    setDevCode(undefined);
    setStep("code");
    if (import.meta.env.DEV) {
      setDevCode(await fetchCapturedAuthCode(email));
    }
  }

  function useAnotherEmail() {
    if (proposal.waiting) return proposal.leave(proposal.waiting.draftId);
    verification.restart({ keepWait: false });
    request.clearFailure();
    setStep("email");
    setDevCode(undefined);
    window.sessionStorage.removeItem(pendingSignInKey(returnTo));
  }

  return (
    <main className="signin-page">
      <SignInIntro />
      <section className="signin-panel">
        <div className="panel-number">01</div>
        <div>
          <div className="eyebrow">{labels.purpose}</div>
          <h2>
            {step === "email" ? "Start with your email" : "Check your inbox"}
          </h2>
          <p className="muted">
            {step === "email"
              ? "We’ll send a short-lived code. No password to remember."
              : `Enter the six-digit code sent to ${email}.`}
          </p>
          {proposal.waiting && (
            <p className="muted">
              {proposal.waiting.unchanged
                ? "The code signs you in and submits your proposal. This address will own it."
                : "You changed the proposal after asking for this code. The code signs you in, then you can check the proposal before submitting it."}
            </p>
          )}
          {sessionEnded && (
            <p className="invite-notice invite-notice-warning" role="status">
              Your session ended. Sign in with the same email to go back to
              where you were.
            </p>
          )}
        </div>
        {step === "email" ? (
          <SignInEmailForm
            email={email}
            onChange={(value) => {
              setEmail(value);
              request.clearFailure();
            }}
            onSubmit={() => void sendCode()}
            request={request}
          />
        ) : (
          <SignInCodeForm
            devCode={devCode}
            onResend={() => void sendCode()}
            onSubmit={() => void verification.verify(email)}
            onUseAnotherEmail={useAnotherEmail}
            otherEmailLabel={
              proposal.waiting ? "Change email" : "Use another email"
            }
            request={request}
            submitLabel={labels.submit}
            verification={verification}
          />
        )}
        {verification.failure && (
          <SignInFailureNotice
            action="Enter your code again"
            failure={verification.failure}
            secondsLeft={verification.wait}
          />
        )}
        {request.failure && (
          <SignInFailureNotice
            action="Ask for a code again"
            failure={request.failure}
            secondsLeft={request.wait}
          />
        )}
      </section>
    </main>
  );
}

function SignInIntro() {
  return (
    <section className="signin-intro">
      <div className="eyebrow">Program operations, one connected board</div>
      <h1>
        Build the event.
        <br />
        Keep the thread.
      </h1>
      <p>
        Move from proposals to a published agenda without losing the people,
        decisions, or details between them.
      </p>
      <div className="route-line" aria-hidden="true">
        <span>CFP</span>
        <i />
        <span>Review</span>
        <i />
        <span>Agenda</span>
        <i />
        <span>Ready</span>
      </div>
    </section>
  );
}

function SignInEmailForm({
  email,
  onChange,
  onSubmit,
  request,
}: {
  email: string;
  onChange: (email: string) => void;
  onSubmit: () => void;
  request: CodeRequest;
}) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <Field label="Email address" name="email">
        <input
          autoComplete="email"
          id="email"
          name="email"
          onChange={(event) => onChange(event.target.value)}
          placeholder="you@example.com"
          required
          type="email"
          value={email}
        />
      </Field>
      <button
        className="primary-button"
        disabled={request.sending || request.wait > 0}
        type="submit"
      >
        {request.sending ? "Sending…" : "Send sign-in code"}
      </button>
    </form>
  );
}

function SignInCodeForm({
  devCode,
  onResend,
  onSubmit,
  onUseAnotherEmail,
  otherEmailLabel,
  request,
  submitLabel,
  verification,
}: {
  devCode: string | undefined;
  onResend: () => void;
  onSubmit: () => void;
  onUseAnotherEmail: () => void;
  otherEmailLabel: string;
  request: CodeRequest;
  submitLabel: string;
  verification: ReturnType<typeof useCodeVerification>;
}) {
  const busy = request.sending || verification.verifying;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {devCode && (
        <div className="dev-code">
          Local code: <strong>{devCode}</strong>
        </div>
      )}
      <Field label="Sign-in code" name="code">
        <input
          autoComplete="one-time-code"
          id="code"
          inputMode="numeric"
          name="code"
          onChange={(event) => verification.enterCode(event.target.value)}
          pattern="[0-9]{6}"
          placeholder="000000"
          required
          value={verification.code}
        />
      </Field>
      <div className="code-actions">
        <button
          className="primary-button"
          disabled={busy || verification.wait > 0}
          type="submit"
        >
          {verification.verifying ? "Verifying…" : submitLabel}
        </button>
        <button
          className="text-button"
          disabled={busy || request.wait > 0}
          onClick={onResend}
          type="button"
        >
          {request.sending ? "Resending…" : "Resend code"}
        </button>
        <button
          className="text-button"
          disabled={busy}
          onClick={onUseAnotherEmail}
          type="button"
        >
          {otherEmailLabel}
        </button>
      </div>
    </form>
  );
}

async function fetchCapturedAuthCode(
  email: string,
): Promise<string | undefined> {
  const response = await fetch(
    `/api/dev/auth-code?email=${encodeURIComponent(email)}`,
  );
  if (!response.ok) return;
  const captured: unknown = await response.json();
  return typeof captured === "object" &&
    captured !== null &&
    "code" in captured &&
    typeof captured.code === "string"
    ? captured.code
    : undefined;
}
