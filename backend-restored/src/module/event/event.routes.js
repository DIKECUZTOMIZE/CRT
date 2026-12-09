import { Router } from "express";

import { authMiddleware, requireRole } from "../../middleware/auth.middleware.js";
import { validate } from "../../validator/validate.js";
import asyncHandle from "../../shared/utils/asyncHandle.js";
import { createEventSchema, updateEventSchema } from "../../schema/event.schema.js";
import {
    completeEventController,
    createEventController,
    deleteEventController,
    getOrganizerEventByIdController,
    getOrganizerEventsController,
    getPublicEventByIdController,
    getPublicEventsController,
    incrementEventViewsController,
    rateEventController,
    updateEventController,
} from "./event.controller.js";

const eventRouter = Router();

eventRouter.get("/public", asyncHandle(getPublicEventsController));
eventRouter.get("/public/:id", asyncHandle(getPublicEventByIdController));
eventRouter.post("/public/:id/view", asyncHandle(incrementEventViewsController));
eventRouter.post(
    "/public/:id/rate",
    authMiddleware,
    requireRole("USER", "ORGANIZER", "ADMIN"),
    asyncHandle(rateEventController)
);

eventRouter.use(authMiddleware, requireRole("ORGANIZER", "ADMIN"));


console.log("Event routes loaded successfully.");
eventRouter.get("/", asyncHandle(getOrganizerEventsController));
eventRouter.get("/:id", asyncHandle(getOrganizerEventByIdController));
eventRouter.post(
    "/",
    validate(createEventSchema),
    asyncHandle(createEventController)
);
eventRouter.put(
    "/:id",
    validate(updateEventSchema),
    asyncHandle(updateEventController)
);
eventRouter.post(
    "/:id/complete",
    requireRole("ORGANIZER", "ADMIN"),
    asyncHandle(completeEventController)
);
eventRouter.delete("/:id", asyncHandle(deleteEventController));

export default eventRouter;
