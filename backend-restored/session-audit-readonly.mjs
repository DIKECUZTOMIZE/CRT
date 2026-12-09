import mongoose from "mongoose";

await mongoose.connect(process.env.MONGO_URI);

const collection = mongoose.connection.collection("sessions");
const [count, indexes, sample] = await Promise.all([
  collection.countDocuments(),
  collection.indexes(),
  collection.find(
    {},
    {
      projection: {
        userId: 1,
        expiresAt: 1,
        refreshToken: 1,
        refreshTokens: 1,
        sessionIds: 1
      }
    }
  ).limit(3).toArray()
]);

console.log(JSON.stringify({
  count,
  indexes: indexes.map(({ name, key, expireAfterSeconds }) => ({
    name,
    key,
    expireAfterSeconds
  })),
  sample: sample.map((s) => ({
    hasLegacyToken: Boolean(s.refreshToken),
    hasUserToken: Boolean(s.refreshTokens?.user),
    hasOrganizerToken: Boolean(s.refreshTokens?.organizer),
    hasUserSessionId: Boolean(s.sessionIds?.user),
    hasOrganizerSessionId: Boolean(s.sessionIds?.organizer),
    expiresAt: s.expiresAt
  }))
}, null, 2));

await mongoose.disconnect();
