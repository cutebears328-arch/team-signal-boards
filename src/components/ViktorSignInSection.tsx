import { useAuthActions } from "@convex-dev/auth/react";
import { Loader2 } from "lucide-react";
import { useId, useState } from "react";
import { useSearchParams } from "react-router";
import {
  markViktorSignInAttempt,
  oauthCallbackUrl,
  rememberOAuthReturn,
  VIKTOR_SIGN_IN_FAILED_VALUE,
  VIKTOR_SIGN_IN_PARAM,
} from "@/auth/oauthReturn";
import { controlStyles } from "@/components/controlStyles";
import { cn } from "@/lib/utils";
import {
  getEmailPasswordSignInAvailable,
  getViktorSignInAvailable,
} from "@/lib/viktor-spaces-access/config";
import { Button, Separator } from "@/ui";

/**
 * "Sign in with Viktor" — one-click sign-in for members of the Viktor
 * workspace that owns this app. First click runs the OAuth round trip and
 * creates the account automatically; afterwards the stored Convex Auth
 * session keeps the user signed in.
 *
 * The round trip lands on the dedicated callback route, which resolves the
 * outcome and comes back here with an explicit failure param when the
 * attempt was denied — this component never infers failure from transient
 * auth state, so no error can flash during a successful sign-in.
 */
export function ViktorSignInSection() {
  const { signIn } = useAuthActions();
  const [searchParams] = useSearchParams();
  const [redirecting, setRedirecting] = useState(false);
  const [redirectFailed, setRedirectFailed] = useState(false);

  const available = getViktorSignInAvailable();
  const emailPasswordAvailable = getEmailPasswordSignInAvailable();
  if (!available) {
    return null;
  }

  const refusedUnproven =
    !redirectFailed && searchParams.get(VIKTOR_SIGN_IN_PARAM) === "unproven";
  const attemptFailed =
    redirectFailed ||
    refusedUnproven ||
    searchParams.get(VIKTOR_SIGN_IN_PARAM) === VIKTOR_SIGN_IN_FAILED_VALUE;

  const handleViktorSignIn = async () => {
    setRedirectFailed(false);
    setRedirecting(true);
    markViktorSignInAttempt();
    rememberOAuthReturn();
    try {
      await signIn("viktor", {
        redirectTo: oauthCallbackUrl(),
      });
    } catch {
      setRedirecting(false);
      setRedirectFailed(true);
    }
  };

  return (
    <>
      <Button
        data-viktor-auth="viktor-sign-in"
        onClick={handleViktorSignIn}
        disabled={redirecting}
        className={cn(controlStyles.secondaryButton, "w-full h-11")}
      >
        {redirecting ? (
          <Loader2 className="size-4 animate-spin" />
        ) : (
          <ViktorAvatar className="size-4 shrink-0" />
        )}
        {redirecting ? "Redirecting..." : "Sign in with Viktor"}
      </Button>
      <p className="text-xs text-muted-foreground text-center">
        One-click sign-in for members of this app's workspace
      </p>
      {attemptFailed && !redirecting && (
        <p
          data-viktor-auth={
            emailPasswordAvailable
              ? "viktor-sign-in-failed-use-email"
              : "viktor-sign-in-failed"
          }
          data-viktor-sign-in-refusal={refusedUnproven ? "unproven" : undefined}
          className="text-sm text-destructive bg-destructive/10 rounded-lg px-3 py-2"
        >
          {refusedUnproven
            ? "Viktor sign-in didn't complete: Viktor hasn't confirmed your email address yet. Sign in to Viktor once with a code sent to your email, then open this Space again."
            : emailPasswordAvailable
              ? "Viktor sign-in didn't complete. You may not be a member of this app's workspace — sign in with email and password instead."
              : "Viktor sign-in didn't complete. You may not be a member of this app's workspace."}
        </p>
      )}

      {emailPasswordAvailable && (
        <div data-viktor-auth="email-divider" className="relative py-4">
          <Separator className="h-px w-full bg-border" />
          <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 bg-background px-3 text-xs text-muted-foreground">
            or continue with email
          </span>
        </div>
      )}
    </>
  );
}

function ViktorAvatar({ className }: { className?: string }) {
  const id = useId().replace(/\W/g, "");
  const gradientId = `${id}-gradient`;
  const blurId = `${id}-blur`;
  const tileClipId = `${id}-tile`;
  const groundClipId = `${id}-ground`;
  const letterClipId = `${id}-letter`;

  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <g clipPath={`url(#${tileClipId})`}>
        <rect width="16" height="16" rx="1" fill="#EAE8E8" />
        <g clipPath={`url(#${groundClipId})`}>
          <rect width="16" height="16" fill="#EAE8E8" />
          <rect width="16" height="16" fill={`url(#${gradientId})`} />
          <g
            opacity="0.5"
            filter={`url(#${blurId})`}
            style={{ mixBlendMode: "plus-lighter" }}
          >
            <ellipse
              cx="8.00001"
              cy="-2.77638"
              rx="14.0561"
              ry="2.51572"
              fill="#FFF5AC"
            />
          </g>
        </g>
        <g clipPath={`url(#${letterClipId})`}>
          <path
            d="M3.64762 3.17448H6.68013C6.76322 3.17448 6.83245 3.22987 6.83245 3.3268V9.65492H7.3448C8.23101 9.65492 8.67412 9.18412 8.67412 8.22867V3.3268C8.67412 3.24372 8.72951 3.17448 8.82644 3.17448H11.859C11.942 3.17448 12.0113 3.22987 12.0113 3.3268V9.08719C12.0113 11.192 9.90651 12.8259 7.10939 12.8259H3.64762C3.56454 12.8259 3.4953 12.7705 3.4953 12.6736V3.3268C3.4953 3.24372 3.55069 3.17448 3.64762 3.17448Z"
            fill="white"
          />
        </g>
      </g>
      <defs>
        <filter
          id={blurId}
          x="-7.38716"
          y="-6.62317"
          width="30.7743"
          height="7.69359"
          filterUnits="userSpaceOnUse"
          colorInterpolationFilters="sRGB"
        >
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feBlend
            mode="normal"
            in="SourceGraphic"
            in2="BackgroundImageFix"
            result="shape"
          />
          <feGaussianBlur stdDeviation="0.665535" />
        </filter>
        <radialGradient
          id={gradientId}
          cx="0"
          cy="0"
          r="1"
          gradientUnits="userSpaceOnUse"
          gradientTransform="translate(8.75834 -1.78854) rotate(90) scale(19.0863 24.7226)"
        >
          <stop offset="0.0546736" stopColor="#FFBD9E" />
          <stop offset="0.408654" stopColor="#9580FF" />
          <stop offset="0.8" stopColor="#7749FF" />
          <stop offset="1" stopColor="#1E0079" />
        </radialGradient>
        <clipPath id={tileClipId}>
          <rect width="16" height="16" rx="1" fill="white" />
        </clipPath>
        <clipPath id={groundClipId}>
          <rect width="16" height="16" fill="white" />
        </clipPath>
        <clipPath id={letterClipId}>
          <rect
            width="8.51597"
            height="9.65143"
            fill="white"
            transform="translate(3.74194 3.17448)"
          />
        </clipPath>
      </defs>
    </svg>
  );
}
