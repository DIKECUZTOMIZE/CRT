import { useEffect } from "react";
import { useDispatch, useSelector } from "react-redux";

import { bootstrapAuth, organizerSessionExpired } from "../../feature/Auth/state/auth.slice.js";

const AuthBootstrap = ({ children }) => {
  const dispatch = useDispatch();
  const { status } = useSelector((state) => state.auth);

  useEffect(() => {
    if (status === "idle") {
      dispatch(bootstrapAuth());
    }
  }, [dispatch, status]);
  useEffect(() => {
    const handleOrganizerSessionExpired = () => {
      dispatch(organizerSessionExpired());
    };

    window.addEventListener("crt:organizer-session-expired", handleOrganizerSessionExpired);

    return () => {
      window.removeEventListener("crt:organizer-session-expired", handleOrganizerSessionExpired);
    };
  }, [dispatch]);

  if (status === "idle" || status === "loading") {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-white px-4 text-center" role="status" aria-live="polite">
        <style>{`
          @keyframes crt-session-letter-appear {
            from { opacity: 0; transform: translateY(8px); }
            to { opacity: 1; transform: translateY(0); }
          }
          @keyframes crt-session-dot-bounce {
            0%, 60%, 100% { transform: translateY(0); opacity: 0.55; }
            30% { transform: translateY(-5px); opacity: 1; }
          }
          .crt-session-letter {
            display: inline-block;
            opacity: 0;
            animation: crt-session-letter-appear 520ms ease-out forwards;
          }
          .crt-session-dot {
            display: block;
            width: 7px;
            height: 7px;
            border-radius: 9999px;
            background: #246B45;
            animation: crt-session-dot-bounce 900ms ease-in-out infinite;
          }
        `}</style>

        <div
          className="flex items-center gap-1 text-4xl font-extrabold tracking-[0.16em] text-[#246B45]"
          aria-label="CRT"
        >
          <span className="crt-session-letter" style={{ animationDelay: "0ms" }}>C</span>
          <span className="crt-session-letter" style={{ animationDelay: "520ms" }}>R</span>
          <span className="crt-session-letter" style={{ animationDelay: "1040ms" }}>T</span>
        </div>

        <div className="mt-5 flex items-center gap-2" aria-hidden="true">
          <span className="crt-session-dot" style={{ animationDelay: "0ms" }} />
          <span className="crt-session-dot" style={{ animationDelay: "150ms" }} />
          <span className="crt-session-dot" style={{ animationDelay: "300ms" }} />
        </div>

        <p className="mt-5 text-sm font-medium tracking-wide text-[#246B45]">
          Finding your next competition...
        </p>
      </div>
    );
  }

  return children;
};

export default AuthBootstrap;
