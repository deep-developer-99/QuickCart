import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { addRecentSearch } from "../../hooks/useRecentSearches";
import { useSearchSuggestions } from "../../hooks/useSearchSuggestions";
import RotatingSearchPlaceholder from "./RotatingSearchPlaceholder";
import { SEARCH_PLACEHOLDER_FALLBACK } from "./searchPlaceholder";
import "./SearchBar.css";

const SearchBar = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const isSearchPage = location.pathname === "/search";
  const locationQuery = isSearchPage
    ? new URLSearchParams(location.search).get("q") || ""
    : "";
  const { config } = useSearchSuggestions();
  const [isFocused, setIsFocused] = useState(false);
  const [value, setValue] = useState(locationQuery);

  useEffect(() => {
    setValue(locationQuery);
  }, [location.pathname, location.search]);

  const openSearch = () => {
    if (!isSearchPage) {
      const query = value;
      navigate(query ? `/search?q=${encodeURIComponent(query)}` : "/search");
    }
  };

  const handleChange = (nextValue: string) => {
    setValue(nextValue);
    navigate(nextValue ? `/search?q=${encodeURIComponent(nextValue)}` : "/search", {
      replace: isSearchPage,
    });
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const query = value.trim();
    if (!query) return;
    addRecentSearch(query);
    setValue(query);
    navigate(`/search?q=${encodeURIComponent(query)}`, {
      replace: isSearchPage,
    });
  };

  const handleClear = () => {
    if (isSearchPage) {
      setValue("");
      navigate("/search", { replace: true });
    }
  };

  const handleFocus = () => {
    setIsFocused(true);
    openSearch();
  };

  const handleBlur = () => {
    setIsFocused(false);
  };

  return (
    <form
      className="quickcart-search"
      onSubmit={handleSubmit}
      role="search"
      onClick={openSearch}
    >
      <button type="submit" className="quickcart-search-submit" aria-label="Search">
        <svg
          className="quickcart-search-icon"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <circle
            cx="10.8"
            cy="10.8"
            r="6.8"
            stroke="currentColor"
            strokeWidth="1.8"
          />
          <path
            d="m16 16 4.2 4.2"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      </button>
      {!value && !isFocused && (
        <RotatingSearchPlaceholder
          {...config}
        />
      )}
      <input
        type="search"
        value={value}
        onChange={(event) => handleChange(event.target.value)}
        onFocus={handleFocus}
        onBlur={handleBlur}
        placeholder={!value && isFocused ? SEARCH_PLACEHOLDER_FALLBACK : ""}
        aria-label="Search products"
      />
      {value && (
        <button
          type="button"
          className="quickcart-search-clear"
          onClick={handleClear}
          aria-label="Clear search"
        >
          ×
        </button>
      )}
    </form>
  );
};

export default SearchBar;
