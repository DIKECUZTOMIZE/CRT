import React from "react";

import UserLogin from "../../../Auth/page/ui/UserLogin";
import UserRegister from "../../../Auth/page/ui/UserRegister";

import Hero from "../../page/components/Hero/Hero";
import RecentEvents from "../../page/components/CompetitionSection/RecentEvents";
import NearbyEvents from "../../page/components/CompetitionSection/NearbyEvents";
import BudgetFriendly from "../../page/components/CompetitionSection/BudgetFriendly";
import PopularEvents from "../../page/components/CompetitionSection/PopularEvents";
import HighBudget from "../../page/components/CompetitionSection/HighBudget";

import { useHomePage } from "../../hook/useHomePage.js";

const sectionMap = {
  popularCompetitions: PopularEvents,
  recentCompetitions: RecentEvents,
  nearbyCompetitions: NearbyEvents,
  budgetFriendlyCompetitions: BudgetFriendly,
  highBudgetCompetitions: HighBudget,
};

export const Home = ({ initialLoginOpen = false, initialRegisterOpen = false }) => {
  const {
    authUser,
    isAuthModalOpen,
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
    eventsError,
    refetchEvents,
    savedIds,
    handleToggleSave,
    closeAuthModal,
  } = useHomePage({ initialLoginOpen, initialRegisterOpen });
  const shouldSkipHomeLoginModal = import.meta.env.DEV && window.location.pathname === "/";
  const hasHomeRequestError = Boolean(eventsError || homeSlidesError);

  const handleRetry = () => {
    if (eventsError) {
      refetchEvents?.();
    }

    if (homeSlidesError) {
      refetchHomeSlides?.();
    }
  };

  return (
    <div className="min-h-screen bg-[#FAFCFA] text-slate-900">
      {!authUser && isAuthModalOpen && !shouldSkipHomeLoginModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm">
          <div className="h-full w-full overflow-y-auto">
            {initialRegisterOpen ? (
              <UserRegister onClose={closeAuthModal} />
            ) : (
              <UserLogin onClose={closeAuthModal} />
            )}
          </div>
        </div>
      )}

      <Hero
        selectedCategory={selectedCategory}
        onSelectCategory={setSelectedCategory}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        activeFilter={activeQuickFilter}
        onFilterChange={handleQuickFilterChange}
        slides={homeSlides}
      />

      <main className="mx-auto w-full max-w-7xl space-y-4 px-3 pb-[calc(env(safe-area-inset-bottom)+1.25rem)] pt-2 sm:space-y-6 sm:px-5 lg:px-8">
        {hasHomeRequestError ? (
          <div className="flex min-h-64 flex-col items-center justify-center rounded-2xl border border-rose-200 bg-rose-50 px-6 py-10 text-center text-slate-700">
            <p className="text-lg font-semibold text-slate-900">We couldn’t load the Home page right now.</p>
            <p className="mt-2 max-w-md text-sm text-slate-600">
              Please check your connection and try again.
            </p>
            <button
              type="button"
              onClick={handleRetry}
              className="mt-5 rounded-full bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-emerald-500"
            >
              Retry
            </button>
          </div>
        ) : isLoading ? (
          <div className="flex h-64 items-center justify-center">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-emerald-500 border-t-transparent" />
          </div>
        ) : (
          <>
            {visibleHomeSections.map(({ key }) => {
              const SectionComponent = sectionMap[key];

              if (!SectionComponent) {
                return null;
              }

              return (
                <SectionComponent
                  key={key}
                  sectionKey={key}
                  competitions={homeSections[key]}
                  category={selectedCategory}
                  search={searchQuery}
                  filter={activeQuickFilter}
                  quickFilters={activeQuickFilter}
                  savedIds={savedIds}
                  onToggleSave={handleToggleSave}
                />
              );
            })}

            {!visibleHomeSections.length && !isLoading && (
              <div className="rounded-2xl border border-dashed border-slate-700 bg-slate-900/60 px-4 py-10 text-center text-sm text-slate-400">
                No events match your search or filter. Try a different keyword or reset the filter.
              </div>
            )}

            {hasNextPage && (
              <div className="flex items-center justify-center py-4 text-xs text-slate-400">
                {isFetchingNextPage ? "Loading more events..." : "Scroll for more events"}
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
};

export default Home;