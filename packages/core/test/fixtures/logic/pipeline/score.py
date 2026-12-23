import joblib
from sklearn.linear_model import LogisticRegression


def train(rows, labels):
    model = LogisticRegression(C=0.5)
    model.fit(rows, labels)
    joblib.dump(model, "model.joblib")


def flag(rows):
    model = joblib.load("model.joblib")
    scores = model.predict_proba(rows)[:, 1]
    return [score >= 0.8 for score in scores]
