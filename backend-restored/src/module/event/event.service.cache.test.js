import assert from "node:assert/strict";
import { register } from "node:module";
import { beforeEach, describe, it } from "node:test";

const moduleStubs = {
    "../../model/event.model.js": `
        const mocks = globalThis.__eventServiceCacheMocks;
        export default mocks.eventModel;
        export const deriveEventStatus = (...args) => mocks.deriveEventStatus(...args);
        export const shouldAutoCompleteByEndTime = (...args) => mocks.shouldAutoCompleteByEndTime(...args);
    `,
    "../../model/user.model.js": `
        export default globalThis.__eventServiceCacheMocks.userModel;
    `,
    "../../config/redis.js": `
        export const getRedisClient = () => globalThis.__eventServiceCacheMocks.getRedisClient();
    `,
    "../../config/logger.js": `
        export const logger = globalThis.__eventServiceCacheMocks.logger;
    `,
    "../../dao/event.dao.js": `
        const dao = globalThis.__eventServiceCacheMocks.dao;
        export const createEvent = (...args) => dao.createEvent(...args);
        export const deleteEventByIdForOrganizer = (...args) => dao.deleteEventByIdForOrganizer(...args);
        export const getEventByIdForOrganizer = (...args) => dao.getEventByIdForOrganizer(...args);
        export const getEventsByOrganizer = (...args) => dao.getEventsByOrganizer(...args);
        export const buildExpectedEventStateFilter = (...args) => dao.buildExpectedEventStateFilter(...args);
        export const updateEventByIdForOrganizer = (...args) => dao.updateEventByIdForOrganizer(...args);
    `,
    "../notification/notification.service.js": `
        export const createNotificationService = (...args) =>
            globalThis.__eventServiceCacheMocks.createNotificationService(...args);
    `,
};

const resolver = `
    const moduleStubs = ${JSON.stringify(moduleStubs)};
    export async function resolve(specifier, context, nextResolve) {
        if (
            context.parentURL?.endsWith("/module/event/event.service.js") &&
            moduleStubs[specifier]
        ) {
            return {
                url: "data:text/javascript," + encodeURIComponent(moduleStubs[specifier]),
                shortCircuit: true,
            };
        }

        return nextResolve(specifier, context);
    }
`;

register(`data:text/javascript,${encodeURIComponent(resolver)}`, import.meta.url);

const operations = [];
const warnings = [];
let redisClient;
let failRedisGetter;
let failLogger;

const mocks = {
    eventModel: {},
    userModel: {},
    dao: {
        createEvent: async () => null,
        deleteEventByIdForOrganizer: async () => null,
        getEventByIdForOrganizer: async () => null,
        getEventsByOrganizer: async () => [],
        buildExpectedEventStateFilter: () => ({}),
        updateEventByIdForOrganizer: async () => null,
    },
    deriveEventStatus: (event) => event?.status || "upcoming",
    shouldAutoCompleteByEndTime: () => false,
    createNotificationService: async () => null,
    getRedisClient: () => {
        if (failRedisGetter) {
            throw new Error("redis getter failed");
        }
        return redisClient;
    },
    logger: {
        warn: (...args) => {
            if (failLogger) {
                throw new Error("logger failed");
            }
            warnings.push(args);
        },
        error: (...args) => {
            warnings.push(args);
        },
    },
};

globalThis.__eventServiceCacheMocks = mocks;

const {
    createEventService,
    deleteEventService,
    getPublicEventsService,
    incrementEventViewsService,
    submitEventRatingService,
    updateEventService,
} = await import("./event.service.js");

const leanQuery = (result) => ({
    lean: async () => result,
});

const createRedisClient = ({ failAt } = {}) => {
    const values = new Map([["public:events:test", "legacy"]]);

    return {
        isOpen: true,
        values,
        async get(key) {
            operations.push(["get", key]);
            return values.get(key) ?? null;
        },
        async set(key, value, options = {}) {
            operations.push(["set", key, value, options]);
            if (options.NX && values.has(key)) return null;
            values.set(key, String(value));
            return "OK";
        },
        async incr(key) {
            operations.push(["incr", key]);
            if (failAt === "incr") throw new Error("redis increment failed");
            const next = Number(values.get(key) || 0) + 1;
            values.set(key, String(next));
            return next;
        },
        async eval(script, { keys, arguments: args }) {
            operations.push(["eval", keys, args]);
            if (values.get(keys[0]) !== args[0]) return script.includes('return redis.call("GET", KEYS[2])') ? null : 0;

            if (script.includes('return redis.call("GET", KEYS[2])')) {
                return values.get(keys[1]) ?? null;
            }

            const ttl = args[args.length - 1];
            for (let index = 1; index < keys.length; index += 1) {
                values.set(keys[index], args[index]);
                operations.push(["cache-write", keys[index], ttl]);
            }
            return 1;
        },
        async keys(pattern) {
            operations.push(["keys", pattern]);
            if (failAt === "keys") {
                throw Object.assign(new Error("sensitive test marker"), {
                    name: "sensitive name marker",
                    code: "sensitive code marker",
                });
            }
            const prefix = pattern.replace("*", "");
            return [...values.keys()].filter((key) => key.startsWith(prefix));
        },
        async del(keys) {
            operations.push(["del", keys]);
            if (failAt === "del") {
                throw Object.assign(new Error("sensitive test marker"), {
                    name: "sensitive name marker",
                    code: "sensitive code marker",
                });
            }
            for (const key of keys) values.delete(key);
            return keys.length;
        },
    };
};

beforeEach(() => {
    operations.length = 0;
    warnings.length = 0;
    redisClient = createRedisClient();
    failRedisGetter = false;
    failLogger = false;
});

describe("public event cache invalidation", () => {
    it("invalidates after a successful admin event update", async () => {
        mocks.eventModel.findOneAndUpdate = () => {
            operations.push(["update"]);
            return leanQuery({ _id: "event" });
        };

        await updateEventService("admin", "event", { title: "Updated" }, "ADMIN");

        assert.deepEqual(operations, [
            ["update"],
            ["incr", "crt:public-events:cache-generation"],
            ["keys", "public:events:*"],
            ["del", ["public:events:test"]],
        ]);
    });

    it("does not invalidate when an admin event update returns null", async () => {
        mocks.eventModel.findOneAndUpdate = () => {
            operations.push(["update"]);
            return leanQuery(null);
        };

        assert.equal(await updateEventService("admin", "event", { title: "Updated" }, "ADMIN"), null);
        assert.deepEqual(operations, [["update"]]);
    });

    it("does not invalidate when an admin event update fails", async () => {
        mocks.eventModel.findOneAndUpdate = () => {
            operations.push(["update"]);
            return {
                lean: async () => {
                    throw new Error("update failed");
                },
            };
        };

        await assert.rejects(
            updateEventService("admin", "event", { title: "Updated" }, "ADMIN"),
            /update failed/
        );
        assert.deepEqual(operations, [["update"]]);
    });

    it("invalidates after a successful admin event delete", async () => {
        mocks.eventModel.findOneAndDelete = () => {
            operations.push(["delete"]);
            return leanQuery({ _id: "event" });
        };

        await deleteEventService("admin", "event", "ADMIN");

        assert.deepEqual(operations, [
            ["delete"],
            ["incr", "crt:public-events:cache-generation"],
            ["keys", "public:events:*"],
            ["del", ["public:events:test"]],
        ]);
    });

    it("does not invalidate when an admin event delete returns null", async () => {
        mocks.eventModel.findOneAndDelete = () => {
            operations.push(["delete"]);
            return leanQuery(null);
        };

        assert.equal(await deleteEventService("admin", "event", "ADMIN"), null);
        assert.deepEqual(operations, [["delete"]]);
    });

    it("does not invalidate when an admin event delete fails", async () => {
        mocks.eventModel.findOneAndDelete = () => {
            operations.push(["delete"]);
            return {
                lean: async () => {
                    throw new Error("delete failed");
                },
            };
        };

        await assert.rejects(deleteEventService("admin", "event", "ADMIN"), /delete failed/);
        assert.deepEqual(operations, [["delete"]]);
    });

    it("invalidates after a successful event rating save", async () => {
        mocks.eventModel.findById = async () => ({
            ratings: [],
            async save() {
                operations.push(["save"]);
            },
            toObject() {
                return { ratingsCount: this.ratingsCount, avgRating: this.avgRating };
            },
        });

        await submitEventRatingService("event", "user", 5);

        assert.deepEqual(operations, [
            ["save"],
            ["incr", "crt:public-events:cache-generation"],
            ["keys", "public:events:*"],
            ["del", ["public:events:test"]],
        ]);
    });

    it("does not invalidate when an event rating save fails", async () => {
        mocks.eventModel.findById = async () => ({
            ratings: [],
            async save() {
                operations.push(["save"]);
                throw new Error("rating save failed");
            },
            toObject() {
                return { ratingsCount: this.ratingsCount, avgRating: this.avgRating };
            },
        });

        await assert.rejects(
            submitEventRatingService("event", "user", 5),
            /rating save failed/
        );
        assert.deepEqual(operations, [["save"]]);
    });

    it("logs invalidation failures without logging error messages or credentials", async () => {
        for (const failAt of ["keys", "del"]) {
            operations.length = 0;
            warnings.length = 0;
            redisClient = createRedisClient({ failAt });
            mocks.eventModel.findOneAndUpdate = () => leanQuery({ _id: "event" });

            await updateEventService("admin", "event", { title: "Updated" }, "ADMIN");

            assert.equal(warnings.length, 1);
            assert.deepEqual(warnings[0], ["Public events cache invalidation failed"]);
            assert.equal(JSON.stringify(warnings).includes("sensitive test marker"), false);
            assert.equal(JSON.stringify(warnings).includes("sensitive name marker"), false);
            assert.equal(JSON.stringify(warnings).includes("sensitive code marker"), false);
        }
    });

    it("contains Redis client getter failures after a successful update", async () => {
        failRedisGetter = true;
        mocks.eventModel.findOneAndUpdate = () => {
            operations.push(["update"]);
            return leanQuery({ _id: "event" });
        };

        const updatedEvent = await updateEventService("admin", "event", { title: "Updated" }, "ADMIN");

        assert.deepEqual(updatedEvent, { _id: "event" });
        assert.deepEqual(operations, [["update"]]);
        assert.deepEqual(warnings, [["Public events cache invalidation failed"]]);
    });

    it("contains logger failures after a Redis invalidation failure", async () => {
        failLogger = true;
        redisClient = createRedisClient({ failAt: "keys" });
        mocks.eventModel.findOneAndUpdate = () => {
            operations.push(["update"]);
            return leanQuery({ _id: "event" });
        };

        const updatedEvent = await updateEventService("admin", "event", { title: "Updated" }, "ADMIN");

        assert.deepEqual(updatedEvent, { _id: "event" });
        assert.deepEqual(operations, [
            ["update"],
            ["incr", "crt:public-events:cache-generation"],
            ["keys", "public:events:*"],
        ]);
        assert.deepEqual(warnings, []);
    });
});



describe("public event cache generation safety", () => {
    it("does not publish a stale listing after a view increment invalidates the cache", async () => {
        let releaseFirstQuery;
        let markFirstQueryStarted;
        const firstQueryStarted = new Promise((resolve) => {
            markFirstQueryStarted = resolve;
        });
        const firstQueryGate = new Promise((resolve) => {
            releaseFirstQuery = resolve;
        });
        let queryCount = 0;
        let currentViewsCount = 1;

        mocks.eventModel.countDocuments = async () => 1;
        mocks.eventModel.find = () => {
            queryCount += 1;
            const thisQuery = queryCount;
            return {
                select() { return this; },
                sort() { return this; },
                skip() { return this; },
                limit() { return this; },
                async lean() {
                    if (thisQuery === 1) {
                        markFirstQueryStarted();
                        await firstQueryGate;
                        return [{ _id: "event-1", viewsCount: 0, status: "upcoming" }];
                    }
                    return [{ _id: "event-1", viewsCount: currentViewsCount, status: "upcoming" }];
                },
            };
        };
        mocks.eventModel.findByIdAndUpdate = () => leanQuery({
            _id: "event-1",
            viewsCount: 1,
        });

        const staleRequest = getPublicEventsService({}, { page: 1, limit: 12 });
        await firstQueryStarted;

        await incrementEventViewsService("event-1");
        currentViewsCount = 1;
        releaseFirstQuery();

        const staleResponse = await staleRequest;
        assert.equal(staleResponse.events[0].viewsCount, 0);
        assert.equal(
            [...redisClient.values.keys()].some((key) => key.includes(":generation:0")),
            false,
            "the old generation must not be repopulated after invalidation"
        );

        const freshResponse = await getPublicEventsService({}, { page: 1, limit: 12 });
        assert.equal(freshResponse.events[0].viewsCount, 1);
        assert.ok(
            [...redisClient.values.keys()].some((key) => key.includes("public:events:default:1:12:generation:1")),
            "the fresh generation should be cacheable"
        );
    });

    it("serves the database result when Redis generation access is unavailable", async () => {
        redisClient = { isOpen: false };
        mocks.eventModel.countDocuments = async () => 1;
        mocks.eventModel.find = () => ({
            select() { return this; },
            sort() { return this; },
            skip() { return this; },
            limit() { return this; },
            lean: async () => [{ _id: "event-2", viewsCount: 7, status: "upcoming" }],
        });

        const result = await getPublicEventsService({}, { page: 1, limit: 12 });
        assert.equal(result.events[0].viewsCount, 7);
    });
});

describe("organizer event create notifications", () => {
    const setupOrganizerCreate = () => {
        const createdEvent = {
            _id: "event-create-1",
            organizerId: "organizer-1",
            title: "New test event",
            state: "Assam",
            city: "Guwahati",
            status: "upcoming",
        };

        mocks.dao.createEvent = async () => {
            operations.push(["organizer-create"]);
            return createdEvent;
        };

        mocks.userModel.findById = (userId) => ({
            select: () => ({
                lean: async () => userId === "organizer-1"
                    ? { organizationName: "Test Organizer" }
                    : null,
            }),
        });

        mocks.userModel.find = () => ({
            select: () => ({
                lean: async () => [{
                    _id: "user-1",
                    role: "USER",
                    roles: ["USER"],
                    location: {
                        state: "Assam",
                        isSelected: true,
                    },
                }],
            }),
        });

        return createdEvent;
    };

    it("creates a notification for an eligible selected-state user", async () => {
        const createdEvent = setupOrganizerCreate();
        const notificationCalls = [];

        mocks.createNotificationService = async (notification) => {
            notificationCalls.push(notification);
            operations.push(["notification-create"]);
            return notification;
        };

        const result = await createEventService("organizer-1", {
            title: "New test event",
            state: "Assam",
            city: "Guwahati",
        });

        assert.deepEqual(result, createdEvent);
        assert.equal(notificationCalls.length, 1);
        assert.equal(notificationCalls[0].userId, "user-1");
        assert.equal(notificationCalls[0].title, "New event created");
        assert.equal(notificationCalls[0].type, "event");
        assert.equal(notificationCalls[0].metadata.eventId, "event-create-1");
        assert.equal(notificationCalls[0].link, "/events/event-create-1");

        assert.deepEqual(
            operations.filter(([name]) => name === "notification-create"),
            [["notification-create"]]
        );
    });

    it("does not fail event creation when notification persistence fails", async () => {
        const createdEvent = setupOrganizerCreate();

        mocks.createNotificationService = async () => {
            throw new Error("simulated notification persistence failure");
        };

        const result = await createEventService("organizer-1", {
            title: "New test event",
            state: "Assam",
            city: "Guwahati",
        });

        assert.deepEqual(result, createdEvent);
        assert.ok(
            warnings.some((args) =>
                args[1] === "Organizer event creation notification delivery failed"
            )
        );
    });
});

describe("organizer event update notifications", () => {
    const setupOrganizerUpdate = () => {
        const previousEvent = {
            _id: "event-1",
            organizerId: "organizer-1",
            title: "Old event title",
            state: "Assam",
            status: "upcoming",
            participationSteps: [],
        };

        const updatedEvent = {
            ...previousEvent,
            title: "Updated event title",
        };

        mocks.eventModel.findOne = () => leanQuery(previousEvent);

        mocks.dao.updateEventByIdForOrganizer = async () => {
            operations.push(["organizer-update"]);
            return updatedEvent;
        };

        mocks.userModel.findById = (userId) => ({
            select: () => ({
                lean: async () => userId === "organizer-1"
                    ? { organizationName: "Test Organizer" }
                    : {
                        location: {
                            state: "Assam",
                            isSelected: true,
                        },
                    },
            }),
        });

        mocks.userModel.find = () => ({
            select: () => ({
                lean: async () => [{
                    _id: "user-1",
                    role: "USER",
                    roles: ["USER"],
                    location: {
                        state: "Assam",
                        isSelected: true,
                    },
                }],
            }),
        });

        return updatedEvent;
    };

    it("persists an event notification for an eligible state user", async () => {
        const updatedEvent = setupOrganizerUpdate();
        const notificationCalls = [];

        mocks.createNotificationService = async (notification) => {
            notificationCalls.push(notification);
            operations.push(["notification-create"]);
            return notification;
        };

        const result = await updateEventService(
            "organizer-1",
            "event-1",
            { title: "Updated event title" }
        );

        assert.deepEqual(result, updatedEvent);
        assert.equal(notificationCalls.length, 1);
        assert.equal(notificationCalls[0].userId, "user-1");
        assert.equal(notificationCalls[0].title, "Event updated");
        assert.equal(notificationCalls[0].type, "event");
        assert.equal(notificationCalls[0].metadata.eventId, "event-1");

        assert.deepEqual(
            operations.filter(([name]) => name === "notification-create"),
            [["notification-create"]]
        );
    });

    it("contains notification persistence failures without failing the event update", async () => {
        const updatedEvent = setupOrganizerUpdate();
        let insertAttempted = false;

        mocks.createNotificationService = async () => {
            insertAttempted = true;
            throw new Error("simulated notification persistence failure");
        };

        const result = await updateEventService(
            "organizer-1",
            "event-1",
            { title: "Updated event title" }
        );

        assert.equal(insertAttempted, true);
        assert.deepEqual(result, updatedEvent);
    });
});