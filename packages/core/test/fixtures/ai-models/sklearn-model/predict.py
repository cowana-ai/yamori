import joblib

model = joblib.load("models/forest.joblib")


def flag(rows):
    scores = model.predict_proba(rows)[:, 1]
    return scores >= 0.7
