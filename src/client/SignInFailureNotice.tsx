import { formatWait, type SignInFailure } from "./sign-in-failure";

export function SignInFailureNotice({
  action,
  failure,
  secondsLeft,
}: {
  action: string;
  failure: SignInFailure;
  secondsLeft: number;
}) {
  if (failure.retryAt === undefined) {
    return (
      <p className="form-error" role="alert">
        {failure.message}
      </p>
    );
  }
  if (secondsLeft === 0) {
    return (
      <p className="retry-ready" role="status">
        {action} now.
      </p>
    );
  }
  return (
    <div className="retry-notice">
      <p role="alert">{failure.message}</p>
      <p aria-live="off" role="timer">
        Try again in <strong>{formatWait(secondsLeft)}</strong>
      </p>
    </div>
  );
}
