import joblib
import pandas as pd
from sklearn.ensemble import RandomForestClassifier

frame = pd.read_csv("data/cases.csv")
clf = RandomForestClassifier(n_estimators=200, max_depth=8)
clf.fit(frame.drop(columns=["label"]), frame["label"])
joblib.dump(clf, "models/forest.joblib")
