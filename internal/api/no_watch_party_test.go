package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestWatchPartyIsRefused(t *testing.T) {
	router := NewRouter(Dependencies{})
	for _, tc := range []struct{ method, path string }{
		{http.MethodPost, "/api/v1/watch-together/rooms"},
		{http.MethodGet, "/api/v1/watch-together/rooms/1/ws"},
		{http.MethodPost, "/api/v2/watch-together/rooms"},
		{http.MethodPost, "/api/v2/watch-together/join"},
	} {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(tc.method, tc.path, strings.NewReader("{}")))
		if rec.Code != http.StatusNotFound || !strings.Contains(rec.Body.String(), "Watch Party has been removed") {
			t.Errorf("%s %s = %d %s, want the refusal", tc.method, tc.path, rec.Code, rec.Body)
		}
	}
	for _, path := range []string{"/api/v2/watch-together/capabilities", "/api/v2/watch-togetherness", "/api/v2/playback/sessions", "/rooms"} {
		if isWatchPartyRoute(path) {
			t.Errorf("%s is refused", path)
		}
	}
}
