package api

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5/middleware"

	"github.com/Silo-Server/silo-server/internal/apiv2"
)

// refuseWatchParty answers every Watch Party route as if it did not exist, so
// invite links and older apps cannot open a room either. The capability read
// stays: apps ask it whether to show Watch Party, and it says no.
func refuseWatchParty(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !isWatchPartyRoute(r.URL.Path) {
			next.ServeHTTP(w, r)
			return
		}
		problem := apiv2.NewProblem(apiv2.TypeNotFound, "Watch Party has been removed from this server.")
		problem.Instance = "urn:silo:request:" + middleware.GetReqID(r.Context())
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "application/problem+json")
		w.WriteHeader(problem.Status)
		_ = json.NewEncoder(w).Encode(problem)
	})
}

func isWatchPartyRoute(path string) bool {
	rest, ok := strings.CutPrefix(path, "/api/v1/watch-together")
	if !ok {
		if rest, ok = strings.CutPrefix(path, "/api/v2/watch-together"); !ok {
			return false
		}
		if strings.TrimRight(rest, "/") == "/capabilities" {
			return false
		}
	}
	return rest == "" || strings.HasPrefix(rest, "/")
}
