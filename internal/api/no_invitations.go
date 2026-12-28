package api

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5/middleware"

	"github.com/Silo-Server/silo-server/internal/apiv2"
)

// refuseInvitations answers every route that shares or uses an invitation as if
// it did not exist, so links and codes made earlier stop working too. The
// signup status stays readable, because clients ask for it on the login page,
// and always says signups are off.
//
// install.sh refuses the same routes for the Silo pass-through; keep both in step.
func refuseInvitations(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !isInvitationRoute(r.URL.Path) {
			next.ServeHTTP(w, r)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		if strings.HasSuffix(strings.TrimRight(r.URL.Path, "/"), "/auth/signup") &&
			(r.Method == http.MethodGet || r.Method == http.MethodHead) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"enabled":false}`))
			return
		}
		problem := apiv2.NewProblem(apiv2.TypeNotFound, "Invitations are turned off on this server.")
		problem.Instance = "urn:silo:request:" + middleware.GetReqID(r.Context())
		w.Header().Set("Content-Type", "application/problem+json")
		w.WriteHeader(problem.Status)
		_ = json.NewEncoder(w).Encode(problem)
	})
}

func isInvitationRoute(path string) bool {
	rest, ok := strings.CutPrefix(path, "/api/v1/")
	if !ok {
		if rest, ok = strings.CutPrefix(path, "/api/v2/"); !ok {
			return false
		}
	}
	for _, route := range []string{"invitations", "admin/invitations", "admin/invite-codes", "auth/signup"} {
		if rest == route || strings.HasPrefix(rest, route+"/") {
			return true
		}
	}
	return false
}
