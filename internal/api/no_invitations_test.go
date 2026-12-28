package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestInvitationsAreRefusedByDefault(t *testing.T) {
	router := NewRouter(Dependencies{})
	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/api/v2/invitations/token"},
		{http.MethodPost, "/api/v2/invitations/token/accept"},
		{http.MethodGet, "/api/v2/admin/invitations"},
		{http.MethodPost, "/api/v2/admin/invitations"},
		{http.MethodPost, "/api/v2/admin/invite-codes"},
		{http.MethodPost, "/api/v2/auth/signup"},
		{http.MethodPost, "/api/v1/invitations/token/accept"},
		{http.MethodPost, "/api/v1/admin/invite-codes"},
		{http.MethodPost, "/api/v1/auth/signup"},
	} {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(tc.method, tc.path, strings.NewReader("{}")))
		if rec.Code != http.StatusNotFound || !strings.Contains(rec.Body.String(), "Invitations are turned off") {
			t.Errorf("%s %s = %d %s, want the refusal", tc.method, tc.path, rec.Code, rec.Body)
		}
	}
	for _, version := range []string{"v1", "v2"} {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/"+version+"/auth/signup", nil))
		if rec.Code != http.StatusOK || rec.Body.String() != `{"enabled":false}` {
			t.Errorf("%s signup status = %d %s", version, rec.Code, rec.Body)
		}
	}
}

func TestOnlyInvitationRoutesAreRefused(t *testing.T) {
	for _, path := range []string{"/api/v2/admin/users", "/api/v2/auth/login", "/api/v2/auth/setup", "/api/v2/watch-together/rooms", "/invitations"} {
		if isInvitationRoute(path) {
			t.Errorf("%s is refused", path)
		}
	}
}
