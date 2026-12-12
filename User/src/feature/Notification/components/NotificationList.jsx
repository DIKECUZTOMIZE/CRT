import React, { useEffect, useState } from "react";
import {
  Bell,
  X,
  CalendarDays,
  Pencil,
  Radio,
  CheckCircle2,
  Ban,
  Clock3,
  MapPin,
  ArrowRight,
  Sparkles,
} from "lucide-react";
import { Link } from "react-router";

import { useNotifications } from "../hook/useNotifications.js";
import { resolveNotificationTargetPath } from "../utils/notificationNavigation.js";

const formatRelativeTime = (value) => {
  if (!value) return "Just now";

  const timestamp = new Date(value).getTime();
  if (Number.isNaN(timestamp)) return "Just now";

  const diffMinutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));

  if (diffMinutes < 1) return "Just now";
  if (diffMinutes < 60) return `${diffMinutes} min ago`;

  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours} hr ago`;

  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays} day${diffDays === 1 ? "" : "s"} ago`;
};

const getNotificationData = (notification) => {
  const raw = notification?.raw || {};
  const metadata = notification?.metadata || raw?.metadata || {};
  const message = String(notification?.message || raw?.message || "");
  const originalTitle = String(notification?.title || raw?.title || "");

  const messageLower = message.toLowerCase();
  const titleLower = originalTitle.toLowerCase();

  const eventMatch = message.match(/["“](.+?)["”]/);
  const eventTitle =
    metadata.eventTitle ||
    metadata.eventName ||
    metadata.name ||
    eventMatch?.[1] ||
    "Event";

  const city = metadata.city || raw.city || "";

  const state = metadata.state || raw.state || "";

  const locationMatch = message.match(
    /\bin\s+(.+?)(?:\.|,\s*Current status:|,\s*Status changed from)/i,
  );

  const location =
    metadata.location ||
    [city, state].filter(Boolean).join(", ") ||
    locationMatch?.[1]?.trim() ||
    "";

  const transitionMatch = message.match(
    /status changed from\s+([a-z_-]+)\s+to\s+([a-z_-]+)/i,
  );

  const previousStatus =
    metadata.previousStatus || metadata.oldStatus || transitionMatch?.[1] || "";

  const currentStatus =
    metadata.currentStatus ||
    metadata.newStatus ||
    metadata.status ||
    transitionMatch?.[2] ||
    message.match(/current status:\s*([a-z_-]+)/i)?.[1] ||
    "";

  let action = "details";
  let heading = "Event Information Updated";
  let description =
    "The organizer has updated the event details. View the latest information.";
  let Icon = Pencil;
  let statusLabel = currentStatus;

  const isFinalCancel =
    /final cancel|permanently cancelled|permanently canceled|final cancellation/i.test(
      `${titleLower} ${messageLower}`,
    ) || metadata.cancellationType === "final";

  const isCancelled =
    /cancelled|canceled|cancellation/i.test(messageLower) ||
    /cancelled|canceled|cancellation/i.test(titleLower) ||
    ["cancelled", "canceled"].includes(currentStatus.toLowerCase());

  if (isFinalCancel) {
    action = "final-cancel";
    heading = "Event Permanently Cancelled";
    description =
      "This event has been permanently cancelled and will no longer proceed.";
    Icon = Ban;
    statusLabel = "FINAL CANCEL";
  } else if (isCancelled) {
    action = "cancel";
    heading = "Event Cancellation Notice";
    description = "This event has been cancelled by the organizer.";
    Icon = Ban;
    statusLabel = "CANCELLED";
  } else if (
    currentStatus.toLowerCase() === "postponed" ||
    /postponed/i.test(messageLower)
  ) {
    action = "postponed";
    heading = "Event Postponed";
    description =
      "This event has been postponed. Updated event information may be available soon.";
    Icon = Clock3;
    statusLabel = "POSTPONED";
  } else if (
    currentStatus.toLowerCase() === "complete" ||
    currentStatus.toLowerCase() === "completed"
  ) {
    action = "complete";
    heading = "Event Successfully Completed";
    description = "This event has been marked as completed.";
    Icon = CheckCircle2;
    statusLabel = "COMPLETED";
  } else if (
    previousStatus.toLowerCase() === "upcoming" &&
    currentStatus.toLowerCase() === "live"
  ) {
    action = "live";
    heading = "Event Is Now Live";
    description =
      "The event is now live. You can explore the event and its latest updates.";
    Icon = Radio;
    statusLabel = "LIVE";
  } else if (
    previousStatus.toLowerCase() === "live" &&
    currentStatus.toLowerCase() === "ended"
  ) {
    action = "ended";
    heading = "Event Has Ended";
    description =
      "This event has officially ended. Thank you for your interest.";
    Icon = CheckCircle2;
    statusLabel = "ENDED";
  } else if (
    /created|published|new event/i.test(`${titleLower} ${messageLower}`)
  ) {
    action = "create";
    heading = "New Event Alert";
    description =
      "A new event is now available in your state. Explore the event and check its details.";
    Icon = CalendarDays;
    statusLabel = currentStatus;
  }

  return {
    action,
    heading,
    description,
    eventTitle,
    location,
    previousStatus,
    currentStatus,
    statusLabel,
    Icon,
    message,
  };
};

const getStatusClasses = (status) => {
  const value = String(status || "").toLowerCase();

  if (value === "live") {
    return "bg-emerald-50 text-emerald-700 ring-emerald-200";
  }

  if (value === "upcoming") {
    return "bg-blue-50 text-blue-700 ring-blue-200";
  }

  if (value === "ended" || value === "completed" || value === "complete") {
    return "bg-slate-100 text-slate-600 ring-slate-200";
  }

  if (value === "postponed") {
    return "bg-amber-50 text-amber-700 ring-amber-200";
  }

  if (value.includes("cancel")) {
    return "bg-rose-50 text-rose-700 ring-rose-200";
  }

  return "bg-slate-100 text-slate-600 ring-slate-200";
};

const NotificationList = ({
  selectedState = "",
  isOpen = false,
  onClose,
  onToggle,
}) => {
  const {
    notifications,
    isLoading,
    markNotificationRead,
    markAllNotificationsRead,
    refetch,
  } = useNotifications(selectedState);

  const [showPanel, setShowPanel] = useState(isOpen);

  const hasUnreadNotifications = notifications.some(
    (notification) => !notification.read,
  );

  const unreadCount = notifications.filter(
    (notification) => !notification.read,
  ).length;

  useEffect(() => {
    if (isOpen) {
      setShowPanel(true);
      refetch();
      return undefined;
    }

    const timer = window.setTimeout(() => {
      setShowPanel(false);
    }, 180);

    return () => window.clearTimeout(timer);
  }, [isOpen, refetch]);

  const handleNotificationClick = (notification) => {
    const targetPath = resolveNotificationTargetPath(notification);
    const isValidEventPath = /^\/events\/[a-fA-F0-9]{12,24}$/.test(
      targetPath || "",
    );

    onClose?.();

    if (!targetPath || !isValidEventPath) return;

    if (notification?.id && !notification.read) {
      void markNotificationRead(notification.id).catch((error) => {
        console.error("Failed to mark notification as read:", error);
      });
    }
  };

  const renderNotificationItem = (notification, content) => {
    const targetPath = resolveNotificationTargetPath(notification);
    const isValidEventPath = /^\/events\/[a-fA-F0-9]{12,24}$/.test(
      targetPath || "",
    );

    const className = [
      "group block w-full border-b border-slate-100 px-4 py-4 text-left",
      "transition-all duration-200 hover:bg-emerald-50/40",
      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-500",
      !notification.read ? "bg-emerald-50/30" : "bg-white",
    ].join(" ");

    if (isValidEventPath && targetPath) {
      return (
        <Link
          key={notification.id}
          to={targetPath}
          onClick={(event) => {
            event.stopPropagation();
            handleNotificationClick(notification);
          }}
          className={className}
        >
          {content}
        </Link>
      );
    }

    return (
      <button
        key={notification.id}
        type="button"
        onClick={() => handleNotificationClick(notification)}
        className={className}
      >
        {content}
      </button>
    );
  };

  return (
    <>
      {!isOpen && (
        <button
          type="button"
          onClick={onToggle}
          className="relative flex h-10 w-10 items-center justify-center rounded-full border border-emerald-200 bg-white text-emerald-700 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:border-emerald-400 hover:shadow-md"
          aria-label="Notifications"
        >
          <Bell className="h-[18px] w-[18px]" />

          {hasUnreadNotifications && (
            <span
              className="absolute -right-0.5 -top-0.5 h-3 w-3 rounded-full border-2 border-white bg-red-500"
              aria-label="Unread notifications"
            />
          )}
        </button>
      )}

      {showPanel && (
        <>
          <style>
            {`
              @keyframes crtNotificationOpen {
                from {
                  opacity: 0;
                  transform: translateY(-8px) scale(0.98);
                }
                to {
                  opacity: 1;
                  transform: translateY(0) scale(1);
                }
              }

              @keyframes crtNotificationClose {
                from {
                  opacity: 1;
                  transform: translateY(0) scale(1);
                }
                to {
                  opacity: 0;
                  transform: translateY(-8px) scale(0.98);
                }
              }

              @keyframes crtNotificationItem {
                from {
                  opacity: 0;
                  transform: translateY(7px);
                }
                to {
                  opacity: 1;
                  transform: translateY(0);
                }
              }

              .crt-notification-panel {
                animation: ${
                  isOpen
                    ? "crtNotificationOpen 220ms ease-out both"
                    : "crtNotificationClose 180ms ease-in both"
                };
              }

              .crt-notification-item {
                animation: crtNotificationItem 300ms ease-out both;
              }

              @media (prefers-reduced-motion: reduce) {
                .crt-notification-panel,
                .crt-notification-item {
                  animation: none !important;
                }
              }
            `}
          </style>

          <section
            className="crt-notification-panel fixed left-2 right-2 top-20 z-50 flex max-h-[calc(100dvh-6rem)] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-[0_20px_60px_rgba(15,23,42,0.18)] md:absolute md:left-auto md:right-0 md:top-12 md:w-[390px] md:max-h-[min(620px,calc(100dvh-6rem))]"
            aria-label="Notifications"
          >
            <div className="border-b border-slate-100 bg-gradient-to-r from-white to-emerald-50/60 px-5 py-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-bold tracking-tight text-slate-900">
                      Notifications
                    </h2>

                    {unreadCount > 0 && (
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                        {unreadCount} New
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    Stay updated with your events
                  </p>
                </div>

                <button
                  type="button"
                  onClick={onClose}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-500 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
                  aria-label="Close notifications"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-4 flex items-center justify-between">
                <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">
                  Recent activity
                </p>

                <button
                  type="button"
                  onClick={() => markAllNotificationsRead()}
                  disabled={
                    isLoading ||
                    notifications.length === 0 ||
                    !hasUnreadNotifications
                  }
                  className="text-xs font-semibold text-emerald-700 transition hover:text-emerald-900 disabled:cursor-not-allowed disabled:text-slate-300"
                >
                  Mark all as read
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
              {isLoading ? (
                <div className="px-5 py-12 text-center">
                  <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-emerald-100 border-t-emerald-600" />
                  <p className="mt-3 text-xs text-slate-500">
                    Loading notifications...
                  </p>
                </div>
              ) : notifications.length === 0 ? (
                <div className="px-5 py-12 text-center">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600">
                    <Bell className="h-5 w-5" />
                  </div>
                  <p className="mt-3 text-sm font-semibold text-slate-800">
                    You're all caught up
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    No notifications yet for {selectedState || "your location"}.
                  </p>
                </div>
              ) : (
                <div>
                  {notifications.map((notification, index) => {
                    const data = getNotificationData(notification);
                    const {
                      heading,
                      description,
                      eventTitle,
                      location,
                      previousStatus,
                      currentStatus,
                      statusLabel,
                      Icon,
                      action,
                    } = data;

                    const timestamp = formatRelativeTime(
                      notification.raw?.createdAt ||
                        notification.raw?.updatedAt ||
                        notification.time,
                    );

                    const hasTransition = previousStatus && currentStatus;

                    return renderNotificationItem(
                      notification,
                      <article
                        className="crt-notification-item"
                        style={{
                          animationDelay: `${Math.min(index * 45, 250)}ms`,
                        }}
                      >
                        <div className="flex gap-3">
                          <div
                            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                              action === "live"
                                ? "bg-emerald-100 text-emerald-700"
                                : action === "cancel" ||
                                    action === "final-cancel"
                                  ? "bg-rose-100 text-rose-700"
                                  : action === "postponed"
                                    ? "bg-amber-100 text-amber-700"
                                    : action === "complete" ||
                                        action === "ended"
                                      ? "bg-slate-100 text-slate-700"
                                      : "bg-emerald-50 text-emerald-700"
                            }`}
                          >
                            <Icon className="h-5 w-5" />
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex items-start justify-between gap-2">
                              <h3 className="text-[13px] font-bold leading-5 text-slate-900">
                                {heading}
                              </h3>
                              {!notification.read && (
                                <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-emerald-500 ring-4 ring-emerald-50" />
                              )}
                            </div>

                            <p className="mt-1 text-xs leading-5 text-slate-600">
                              {description}
                            </p>

                            <div className="mt-3 rounded-xl border border-slate-100 bg-slate-50/80 p-3">
                              <div className="flex items-center gap-2">
                                <Sparkles className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                                <p className="break-words text-sm font-bold text-slate-900">
                                  {eventTitle}
                                </p>
                              </div>

                              {location && (
                                <div className="mt-2 flex items-center gap-1.5 text-[11px] text-slate-500">
                                  <MapPin className="h-3.5 w-3.5 shrink-0" />
                                  <span>{location}</span>
                                </div>
                              )}

                              {(hasTransition || statusLabel) && (
                                <div className="mt-3 flex flex-wrap items-center gap-2">
                                  {hasTransition ? (
                                    <>
                                      <span
                                        className={`rounded-md px-2 py-1 text-[9px] font-bold tracking-wide ring-1 ring-inset ${getStatusClasses(
                                          previousStatus,
                                        )}`}
                                      >
                                        {previousStatus.toUpperCase()}
                                      </span>

                                      <ArrowRight className="h-3 w-3 text-slate-400" />

                                      <span
                                        className={`rounded-md px-2 py-1 text-[9px] font-bold tracking-wide ring-1 ring-inset ${getStatusClasses(
                                          currentStatus,
                                        )}`}
                                      >
                                        {currentStatus.toUpperCase()}
                                      </span>
                                    </>
                                  ) : statusLabel ? (
                                    <span
                                      className={`rounded-md px-2 py-1 text-[9px] font-bold tracking-wide ring-1 ring-inset ${getStatusClasses(
                                        statusLabel,
                                      )}`}
                                    >
                                      {statusLabel.toUpperCase()}
                                    </span>
                                  ) : null}
                                </div>
                              )}
                            </div>

                            <div className="mt-3 flex items-center justify-between gap-3">
                              <span className="flex items-center gap-1.5 text-[10px] font-medium text-slate-400">
                                <Clock3 className="h-3 w-3" />
                                {timestamp}
                              </span>

                              <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 transition group-hover:gap-2">
                                View Event
                                <ArrowRight className="h-3.5 w-3.5" />
                              </span>
                            </div>
                          </div>
                        </div>
                      </article>,
                    );
                  })}
                </div>
              )}
            </div>

            {notifications.length > 0 && (
              <div className="border-t border-slate-100 bg-slate-50/70 px-5 py-2.5">
                <p className="text-center text-[10px] font-medium text-slate-400">
                  You're up to date with your event activity
                </p>
              </div>
            )}
          </section>
        </>
      )}
    </>
  );
};

export default NotificationList;
