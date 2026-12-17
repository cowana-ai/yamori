package api

import "net/http"

func Serve() {
	http.HandleFunc("/healthz", health)
	r := newRouter()
	r.Get("/v1/users/{id}", user)
}

func health(w http.ResponseWriter, r *http.Request) {}
func user(w http.ResponseWriter, r *http.Request)   {}
