import mongoose from "mongoose";

await mongoose.connect(process.env.MONGO_URI);
const c = mongoose.connection.collection("sessions");

const fields = [
  ["legacyToken", "refreshToken"],
  ["userToken", "refreshTokens.user"],
  ["organizerToken", "refreshTokens.organizer"],
  ["adminToken", "refreshTokens.admin"],
  ["userSessionId", "sessionIds.user"],
  ["organizerSessionId", "sessionIds.organizer"],
  ["adminSessionId", "sessionIds.admin"]
];

const result = { total: await c.countDocuments() };

for (const [label, path] of fields) {
  result[label] = await c.countDocuments({
    [path]: { $exists: true, $nin: [null, ""] }
  });
}

console.log(JSON.stringify(result, null, 2));
await mongoose.disconnect();
