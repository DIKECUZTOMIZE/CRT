import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSelector } from "react-redux";
import apiClient, { API_ENDPOINTS, normalizeError } from "../../../app/config/axios.js";

import { useHomeEvents } from "./useHomeEvents.jsx";
import { getSavedEvents, toggleSavedEvent } from "../../UserProfile/api/userProfile.api.js";
import {
  DEFAULT_HOME_QUICK_FILTER,
  HOME_SECTION_DEFINITIONS,
  dedupeEventsById,
  dedupeHomeSections,
  getHomeBudgetSections,
  matchesHomeQuickFilter,
  toggleHomeQuickFilter,
} from "../utils/homeSectionUtils.js";

const isKnownBrokenUploadUrl = (value) => {
  if (!value) return false;

  const normalized = String(value).trim();
  return /(?:^|\/)(?:uploads\/)?(?:banner_|test-banner-)[^\s"'<>]+\.(?:avif|jpg|jpeg|png|webp|gif)/i.test(normalized);
};

const fetchHomeSlides = async () => {
  try {
    const response = await apiClient.get(API_ENDPOINTS.homeSlider || "/api/home-slider");
    const slides = Array.isArray(response?.data?.data) ? response.data.data : [];

    return slides
      .filter((slide) => slide && slide.image && !isKnownBrokenUploadUrl(slide.image))
      .map((slide) => ({
        id: slide.id || slide._id || slide.title,
        title: slide.title || "Featured event",
        subtitle: slide.subtitle || slide.description || "",
        image: slide.image,
        description: slide.description || "",
      }));
  } catch (error) {
    throw normalizeError(error);
  }
};

const getViewsCount = (event) => Number(event?.viewsCount ?? event?.viewCount ?? event?.impressions ?? 0) || 0;
const getRatingValue = (event) => Number(event?.rating ?? event?.avgRating ?? 0) || 0;
const getRatingsCount = (event) => Number(event?.ratingsCount ?? event?.ratingCount ?? event?.reviewCount ?? 0) || 0;

const normalizeText = (value) => String(value ?? "").trim().toLowerCase();

const getLocationMatchScore = (event, city, state) => {
  const text = normalizeText([
    event?.location,
    event?.venueAddress,
    event?.city,
    event?.district,
    event?.state,
  ].join(" "));

  const cityText = normalizeText(city);
  const stateText = normalizeText(state);

  if (!text) return 0;
  if (cityText && text.includes(cityText)) return 3;
  if (stateText && text.includes(stateText)) return 2;
  if (text.includes("guwahati") || text.includes("assam") || text.includes("north east")) return 1;
  return 0;
};

export const byNewestFirst = (a, b) => {
  const aTime = new Date(a?.createdAt || a?.updatedAt || a?.eventDate || 0).getTime();
  const bTime = new Date(b?.createdAt || b?.updatedAt || b?.eventDate || 0).getTime();
  return bTime - aTime;
};

export const byPopularity = (a, b) => {
  const aViews = getViewsCount(a);
  const bViews = getViewsCount(b);
  if (bViews !== aViews) return bViews - aViews;

  const aRating = getRatingValue(a);
  const bRating = getRatingValue(b);
  if (bRating !== aRating) return bRating - aRating;

  const aRatingsCount = getRatingsCount(a);
  const bRatingsCount = getRatingsCount(b);
  if (bRatingsCount !== aRatingsCount) return bRatingsCount - aRatingsCount;

  return 0;
};

export const byNearbyPriority = (a, b, city, state) => {
  const aMatch = getLocationMatchScore(a, city, state);
  const bMatch = getLocationMatchScore(b, city, state);

  if (aMatch !== bMatch) return bMatch - aMatch;
  return byPopularity(a, b);
};

export const getHomePageUiState = ({
  isLoading,
  eventsError,
  homeSlidesError,
  visibleHomeSectionsLength = 0,
}) => {
  if (isLoading) {
    return "loading";
  }

  if (eventsError || homeSlidesError) {
    return "error";
  }

  if (visibleHomeSectionsLength === 0) {
    return "empty";
  }

  return "content";
};

export const retryHomePageRequests = ({ eventsRefetch, homeSlidesRefetch, eventsError, homeSlidesError }) => {
  if (!eventsError && !homeSlidesError) {
    return;
  }

  if (eventsError && typeof eventsRefetch === "function") {
    eventsRefetch();
  }

  if (homeSlidesError && typeof homeSlidesRefetch === "function") {
    homeSlidesRefetch();
  }
};

export const useHomePage = ({ initialLoginOpen = false, initialRegisterOpen = false } = {}) => {
  const location = useLocation();
  const navigate = useNavigate();
  const authUser = useSelector((state) => state.auth.user);
  const authStatus = useSelector((state) => state.auth.status);
  const currentLocation = useSelector((state) => state.location);
  const queryClient = useQueryClient();
  const isLocalHomeBypass = import.meta.env.DEV && location.pathname === "/";

  const [selectedCategory, setSelectedCategory] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [activeQuickFilter, setActiveQuickFilter] = useState([DEFAULT_HOME_QUICK_FILTER]);
  const handleQuickFilterChange = (filterName) => {
    setActiveQuickFilter((selectedFilters) => toggleHomeQuickFilter(selectedFilters, filterName));
  };
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(
    !isLocalHomeBypass && Boolean(!authUser && (initialLoginOpen || initialRegisterOpen || ["/login", "/register"].includes(location.pathname)))
  );

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const nextSearch = params.get("search") || "";

    setSearchQuery((prev) => {
      if (prev === nextSearch) return prev;
      return nextSearch;
    });
  }, [location.search]);

  useEffect(() => {
    if (isLocalHomeBypass) {
      setIsAuthModalOpen(false);
      return;
    }

    if (!authUser) {
      setIsAuthModalOpen(Boolean(initialLoginOpen || initialRegisterOpen || ["/login", "/register"].includes(location.pathname)));
    }
  }, [authUser, initialLoginOpen, initialRegisterOpen, isLocalHomeBypass, location.pathname]);

  const closeAuthModal = () => {
    setIsAuthModalOpen(false);

    if (location.pathname === "/login" || location.pathname === "/register") {
      navigate("/", { replace: true });
    }
  };

  const {
    events: allEvents = [],
    isLoading,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
    isError: eventsError,
    error: eventsRequestError,
    refetch: refetchEvents,
  } = useHomeEvents(searchQuery, selectedCategory);

  const homeSlidesQuery = useQuery({
    queryKey: ["home-slider-slides"],
    queryFn: fetchHomeSlides,
    staleTime: 60 * 1000,
    refetchOnWindowFocus: false,
  });
  const homeSlides = homeSlidesQuery.data ?? [];
  const homeSlidesError = homeSlidesQuery.error;
  const refetchHomeSlides = homeSlidesQuery.refetch;

  useEffect(() => {
    const handleScroll = () => {
      const nearBottom = window.innerHeight + window.scrollY >= document.body.offsetHeight - 320;

      if (nearBottom && hasNextPage && !isFetchingNextPage) {
        fetchNextPage();
      }
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);

  const savedEventsQuery = useQuery({
    queryKey: ["user-saved-events"],
    queryFn: getSavedEvents,
    enabled: !!authUser && authStatus === "authenticated",
    staleTime: 60 * 1000,
    refetchOnWindowFocus: false,
  });

  const normalizeSavedId = (event) => String(event?.id ?? event?._id ?? "");

  const savedIds = useMemo(
    () =>
      Array.isArray(savedEventsQuery.data)
        ? savedEventsQuery.data.map((event) => normalizeSavedId(event)).filter(Boolean)
        : [],
    [savedEventsQuery.data]
  );

  const handleToggleSave = async (eventId) => {
    if (!eventId || !authUser) return;

    const targetId = String(eventId);
    const previousSaved = Array.isArray(savedEventsQuery.data) ? savedEventsQuery.data : [];
    const isAlreadySaved = previousSaved.some((event) => normalizeSavedId(event) === targetId);

    queryClient.setQueryData(["user-saved-events"], () => {
      if (isAlreadySaved) {
        return previousSaved.filter((event) => normalizeSavedId(event) !== targetId);
      }

      return [...previousSaved, { id: targetId, _id: targetId }];
    });

    try {
      await toggleSavedEvent(targetId);
    } catch (error) {
      queryClient.setQueryData(["user-saved-events"], previousSaved);
      throw error;
    }
  };

  const effectiveSearchQuery = searchQuery.trim();

  const homeSections = useMemo(() => {
    const safeEvents = Array.isArray(allEvents) ? allEvents : [];
    const userCity = currentLocation?.city && currentLocation.city !== "All India" ? currentLocation.city : "";
    const userState = currentLocation?.state && currentLocation.state !== "India" ? currentLocation.state : "";

    const filteredEvents = dedupeEventsById(
      safeEvents.filter((event) => {
        const matchesCategory =
          selectedCategory === "all" ||
          event?.category?.toLowerCase() === selectedCategory.toLowerCase();

        const searchableText = [
          event?.title,
          event?.tagline,
          event?.category,
          event?.location,
          event?.venueAddress,
          event?.city,
          event?.state,
          event?.district,
          event?.organizerName,
          event?.organizer?.name,
          event?.organizerContact?.name,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();

        const matchesSearch =
          !effectiveSearchQuery || searchableText.includes(effectiveSearchQuery.toLowerCase());

        const matchesQuick = matchesHomeQuickFilter(event, activeQuickFilter);

        return matchesCategory && matchesSearch && matchesQuick;
      })
    );

    const nearbyEvents = [...filteredEvents].sort((a, b) => byNearbyPriority(a, b, userCity, userState));
    const recentEvents = [...filteredEvents].sort(byNewestFirst);
    const popularEvents = [...filteredEvents].sort(byPopularity);
    const budgetSections = getHomeBudgetSections(filteredEvents);

    return dedupeHomeSections({
      popularCompetitions: popularEvents,
      recentCompetitions: recentEvents.slice(0, 8),
      nearbyCompetitions: nearbyEvents.slice(0, 8),
      budgetFriendlyCompetitions: budgetSections.budgetFriendlyCompetitions.slice(0, 8),
      highBudgetCompetitions: budgetSections.highBudgetCompetitions.slice(0, 8),
    });
  }, [allEvents, selectedCategory, effectiveSearchQuery, activeQuickFilter, currentLocation?.city, currentLocation?.state]);

  const visibleHomeSections = HOME_SECTION_DEFINITIONS;

  return {
    authUser,
    authStatus,
    location,
    navigate,
    isAuthModalOpen,
    setIsAuthModalOpen,
    selectedCategory,
    setSelectedCategory,
    searchQuery,
    setSearchQuery,
    activeQuickFilter,
    handleQuickFilterChange,
    homeSlides,
    homeSlidesError,
    refetchHomeSlides,
    homeSections,
    visibleHomeSections,
    isLoading,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
    eventsError,
    eventsRequestError,
    refetchEvents,
    savedIds,
    handleToggleSave,
    closeAuthModal,
    effectiveSearchQuery,
  };
};

export default useHomePage;
