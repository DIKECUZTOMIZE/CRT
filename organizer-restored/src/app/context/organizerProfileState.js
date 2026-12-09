export const profileStateForUser = (state, userId, initialProfile) => {
  if (state?.userId === userId) return state;
  return { userId, profile: initialProfile };
};

export const updateProfileStateForUser = (state, userId, nextProfile, initialProfile) => {
  const currentState = profileStateForUser(state, userId, initialProfile);
  const profile = typeof nextProfile === "function"
    ? nextProfile(currentState.profile)
    : nextProfile;

  return { userId, profile: profile ?? initialProfile };
};
