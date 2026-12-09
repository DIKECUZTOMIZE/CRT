import { useEffect } from "react";

const GoogleOAuthCallback = () => {
    useEffect(() => {
        if (window.opener && !window.opener.closed) {
            window.opener.postMessage(
                { type: "CRT_GOOGLE_AUTH_SUCCESS" },
                window.location.origin
            );
            window.close();
            return;
        }

        window.location.replace("/");
    }, []);

    return <div className="p-6 text-center">Completing Google sign-in...</div>;
};

export default GoogleOAuthCallback;