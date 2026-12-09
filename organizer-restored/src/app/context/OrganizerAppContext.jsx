import { useCallback, useEffect, useMemo, useState } from "react";
import { useSelector } from "react-redux";

import { getOrganizerProfile, updateOrganizerProfile } from "../../feature/Profile/api/profile.api.js";
import { initialProfileData } from "../../feature/Profile/utils/initialProfileData.jsx";
import { OrganizerAppContext } from "./organizerAppContext.js";
import { profileStateForUser, updateProfileStateForUser } from "./organizerProfileState.js";

export const OrganizerAppProvider = ({ children }) => {
  const { user, status } = useSelector((state) => state.auth || {});
  const userId = user?.id ?? null;
  const [authUserState, setAuthUserState] = useState(() => ({ userId, user: user || null }));
  const [profileState, setProfileState] = useState(() => ({ userId, profile: initialProfileData }));
  const [loading, setLoading] = useState(status === "loading");

  const authUser = authUserState.userId === userId ? authUserState.user : user || null;
  const profile = profileStateForUser(profileState, userId, initialProfileData).profile;
  const setProfile = useCallback((nextProfile) => {
    setProfileState((current) =>
      updateProfileStateForUser(current, userId, nextProfile, initialProfileData)
    );
  }, [userId]);

  useEffect(() => {
    setAuthUserState({ userId, user: user || null });
  }, [user, userId]);

  useEffect(() => {
    if (!user || status !== "authenticated") {
      setProfileState({ userId, profile: initialProfileData });
      setLoading(false);
      return;
    }

    setProfileState((current) => current.userId === userId
      ? current
      : { userId, profile: initialProfileData });
    setLoading(false);
  }, [status, user, userId]);

  const updateProfileData = useCallback(async (nextProfile) => {
    const savedProfile = await updateOrganizerProfile(nextProfile);

    setProfile(savedProfile || initialProfileData);

    if (savedProfile?.personal) {
      setAuthUserState((current) => {
        if (current.userId !== userId) return current;
        const prev = current.user;
        return {
          userId,
          user: {
            ...(prev || {}),
            fullName: savedProfile.personal.fullName || prev?.fullName || "",
            email: savedProfile.personal.email || prev?.email || "",
            phone: savedProfile.personal.phone || prev?.phone || "",
            avatar: savedProfile.personal.avatar || prev?.avatar || "",
            organizationName: savedProfile.organization?.name || prev?.organizationName || "",
            organizationType: savedProfile.organization?.type || prev?.organizationType || "",
            website: savedProfile.organization?.website || prev?.website || "",
            address: savedProfile.organization?.address || prev?.address || "",
            bio: savedProfile.organization?.bio || prev?.bio || "",
            isVerified: Boolean(savedProfile.personal.isVerified ?? prev?.isVerified),
            socials: savedProfile.socials || prev?.socials || {},
            settings: savedProfile.settings || prev?.settings || {},
            stats: savedProfile.stats || prev?.stats || {},
          },
        };
      });
    }

    return savedProfile || initialProfileData;
  }, [setProfile, userId]);

  const refreshProfile = useCallback(async () => {
    if (!user) {
      setProfile(initialProfileData);
      return initialProfileData;
    }

    const nextProfile = await getOrganizerProfile(user);
    setProfile(nextProfile || initialProfileData);
    return nextProfile || initialProfileData;
  }, [setProfile, user]);

  const value = useMemo(
    () => ({
      authUser,
      profile,
      loading,
      setProfile,
      refreshProfile,
      updateProfileData,
      status,
    }),
    [authUser, loading, profile, refreshProfile, setProfile, status, updateProfileData]
  );

  return <OrganizerAppContext.Provider value={value}>{children}</OrganizerAppContext.Provider>;
};
