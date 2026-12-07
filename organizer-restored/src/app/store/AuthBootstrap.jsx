import { useEffect } from "react";
import { useDispatch, useSelector } from "react-redux";

import { bootstrapAuth } from "../../feature/Auth/state/auth.slice.js";

const AuthBootstrap = ({ children }) => {
  const dispatch = useDispatch();
  const { status } = useSelector((state) => state.auth);

  useEffect(() => {
    if (status === "idle") {
      dispatch(bootstrapAuth());
    }
  }, [dispatch, status]);

  if (status === "idle" || status === "loading") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-sm text-slate-300">
        Verifying organizer session...
      </div>
    );
  }

  return children;
};

export default AuthBootstrap;
